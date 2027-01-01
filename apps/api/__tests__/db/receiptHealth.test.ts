import {
  WorkspaceRole,
  actorBoundReceiptHealthResponseSchema,
  WorkspaceStatus,
  isWorkspaceRole,
  receiptHealthSchema,
} from '@repo/contracts';
import {
  inboxChannels,
  inboxWebhookEvents as receipts,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { and, eq, sql } from 'drizzle-orm';
import { Hono } from 'hono';

import { errorHandler } from '../../src/middleware/errorHandler';
import type { RequestContext } from '../../src/middleware/types';
import { drainOne, claim } from '../../src/modules/inbox/loops/webhookDrain';
import {
  createReceiptHealthRoutes,
  readReceiptHealth,
  type ReadinessConfig,
} from '../../src/modules/inbox/readiness';
import { createActorBoundReceiptHealthRoutes } from '../../src/modules/inbox/readiness/actorBoundRoutes';
import { createWorkspacesDependencies } from '../../src/modules/workspaces/utils';
import { ReceiptHealthRequestError } from '../../src/modules/inbox/readiness/errors';
import { metaWebhook } from '../../src/webhooks/metaWebhook';
import { inboxTenant } from '../utils/inboxFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';
import { envelope, MESSAGE, PROVIDER, signed } from '../utils/webhookFixtures';

const READY: ReadinessConfig = {
  webhookVerifyTokenSet: true,
  appSecretSet: true,
  secretsKeySet: true,
  receiveLoopEnabled: true,
};
const SECRET_MARKERS = ['canary', 'incoming', 'wamid', '919999999999', 'alias', 'access_token'];

let test: TestDatabase;
beforeAll(async () => {
  test = await createTestDatabase();
});
afterAll(async () => {
  await test?.dispose();
});
beforeEach(async () => {
  await test.truncateAll();
});

// Posts synthetic, signed webhooks through the production router for one tenant's channel.
async function tenant(db: Database, role: WorkspaceRole = WorkspaceRole.ADMIN) {
  const fixture = await inboxTenant(db);
  await db.update(workspaceMembers).set({ role }).where(eq(workspaceMembers.id, fixture.memberId));
  const [channel] = await db
    .select()
    .from(inboxChannels)
    .where(eq(inboxChannels.id, fixture.channelId));
  const router = metaWebhook({ db, provider: PROVIDER });
  const post = (value: object, field = 'messages') =>
    router.request('/whatsapp', signed(envelope(channel!.providerIdentityRef, value, field)));
  const actor = {
    workspaceId: fixture.workspaceId,
    memberId: fixture.memberId,
    userId: fixture.userId,
  };
  return { ...fixture, actor, route: channel!.providerIdentityRef, post };
}

// Makes the next drain eligible without waiting out the backoff.
async function makeDue(db: Database, workspaceId: string) {
  await db
    .update(receipts)
    .set({ nextAttemptAt: new Date(0) })
    .where(eq(receipts.workspaceId, workspaceId));
}

// An early status has no message to correlate with, so the real drain parks it as status_held.
const EARLY_STATUS = { statuses: [{ id: 'out-canary', status: 'read' }] };

describe('receipt health on real Postgres', () => {
  it('reports a genuine failed receipt, then the same receipt parked dead after its bounded retries', async () => {
    const { db } = test;
    const { workspaceId, actor, post } = await tenant(db);
    await post(EARLY_STATUS);

    expect(await drainOne(db)).toBe(true);
    const failed = await readReceiptHealth(db, actor, READY);
    expect(failed.receipts.byStatus).toMatchObject({ failed: 1, dead: 0, done: 0 });
    expect(failed.receipts.failedByError.status_held).toBe(1);
    expect(failed.receipts.oldestUnfinishedAgeSeconds).toBeGreaterThanOrEqual(0);
    expect(failed.recentDead).toEqual([]);
    expect(failed.checks.find((check) => check.key === 'deadReceipts')?.state).toBe('ok');

    for (let attempt = 2; attempt <= 6; attempt += 1) {
      await makeDue(db, workspaceId);
      expect(await drainOne(db)).toBe(true);
    }
    const dead = await readReceiptHealth(db, actor, READY);
    expect(dead.receipts.byStatus).toMatchObject({ failed: 0, dead: 1 });
    expect(dead.receipts.deadByError.status_held).toBe(1);
    expect(dead.recentDead).toMatchObject([
      { source: 'whatsapp', eventType: 'message_status', errorCode: 'status_held', attempts: 6 },
    ]);
    expect(dead.checks.find((check) => check.key === 'deadReceipts')?.state).toBe('attention');
    expect(dead.overall).toBe('attention');
    expect(receiptHealthSchema.safeParse(dead).success).toBe(true);
    // A dead receipt is parked, not retried.
    await makeDue(db, workspaceId);
    expect(await drainOne(db)).toBe(false);
  });

  it('counts a replayed delivery once: duplicates are deduplicated and the receipt finishes done', async () => {
    const { db } = test;
    const { actor, post } = await tenant(db);
    await post({ messages: [MESSAGE] });
    await post({ messages: [MESSAGE] });
    expect(await drainOne(db)).toBe(true);
    await post({ messages: [MESSAGE] });
    expect(await drainOne(db)).toBe(false);

    const health = await readReceiptHealth(db, actor, READY);
    expect(health.receipts.byStatus).toEqual({
      pending: 0,
      processing: 0,
      done: 1,
      failed: 0,
      dead: 0,
    });
    expect(health.receipts.byEventType.inbound_message).toBe(1);
    expect(health.receipts.bySource).toEqual({ whatsapp: 1, instagram: 0 });
    expect(health.receipts.oldestUnfinishedAgeSeconds).toBeNull();
    expect(health.receipts.lastProcessedAt).not.toBeNull();
    expect(health.overall).toBe('local_checks_passed');
  });

  it('classifies a poisoned payload and an expired lease with closed codes', async () => {
    const { db } = test;
    const { actor, post } = await tenant(db);
    await post({ messages: [MESSAGE] });
    await db.update(receipts).set({ payloadRedacted: { type: 'corrupt' } });
    await drainOne(db);
    expect((await readReceiptHealth(db, actor, READY)).receipts.failedByError.invalid_receipt).toBe(
      1
    );

    await db.update(receipts).set({ status: 'processing', attempts: 7, lockedUntil: new Date(0) });
    expect(await claim(db)).toBeDefined();
    await db.update(receipts).set({ status: 'processing', attempts: 7, lockedUntil: new Date(0) });
    await drainOne(db);
    const health = await readReceiptHealth(db, actor, READY);
    expect(health.receipts.deadByError.lease_expired).toBe(1);
    expect(health.receipts.byStatus.dead).toBe(1);
  });

  it('buckets unknown failure text as other and never echoes it, with no identifier or content anywhere', async () => {
    const { db } = test;
    const { workspaceId, actor, post, route, channelId } = await tenant(db);
    await post(EARLY_STATUS);
    await drainOne(db);
    await db
      .update(receipts)
      .set({ lastErrorCode: 'duplicate key value violates "canary" for 919999999999' });

    const health = await readReceiptHealth(db, actor, READY);
    expect(health.receipts.failedByError.other).toBe(1);
    const [row] = await db.select().from(receipts);
    const body = JSON.stringify(health);
    for (const marker of [
      ...SECRET_MARKERS,
      row!.idempotencyKey,
      row!.providerEventRef,
      row!.id,
      route,
      channelId,
    ]) {
      expect(body).not.toContain(marker);
    }
    // The only identifier in the body is the caller's own workspace, which the client binds on.
    expect(body.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi)).toEqual([
      workspaceId,
    ]);
  });

  it('bounds the dead list to the newest entries', async () => {
    const { db } = test;
    const { workspaceId, actor, channelId } = await tenant(db);
    await db.insert(receipts).values(
      Array.from({ length: 25 }, (_, index) => ({
        workspaceId,
        channelId,
        source: 'whatsapp' as const,
        eventType: 'inbound_message' as const,
        providerEventRef: `ref-${index}`,
        idempotencyKey: `key-${index}`,
        status: 'dead' as const,
        attempts: 6,
        lastErrorCode: 'invalid_receipt',
        nextAttemptAt: new Date(Date.UTC(2026, 11, 1, 0, index)),
      }))
    );
    const health = await readReceiptHealth(db, actor, READY);
    expect(health.receipts.byStatus.dead).toBe(25);
    expect(health.recentDead).toHaveLength(20);
    expect(health.recentDead[0]!.parkedAt).toBe('2026-12-01T00:24:00.000Z');
    expect(health.recentDead[19]!.parkedAt).toBe('2026-12-01T00:05:00.000Z');
  });

  it('keeps tenants apart: counts, dead list and channels never include another workspace', async () => {
    const { db } = test;
    const first = await tenant(db);
    const second = await tenant(db);
    await first.post(EARLY_STATUS);
    await second.post(EARLY_STATUS);
    await second.post({ messages: [MESSAGE] });
    await drainOne(db);
    await drainOne(db);
    await drainOne(db);

    const own = await readReceiptHealth(db, first.actor, READY);
    expect(Object.values(own.receipts.byStatus).reduce((a, b) => a + b, 0)).toBe(1);
    expect(own.channels.total).toBe(1);
    const other = await readReceiptHealth(db, second.actor, READY);
    expect(Object.values(other.receipts.byStatus).reduce((a, b) => a + b, 0)).toBe(2);
    // A workspace with no channel and no receipts reads as zeros, and still needs attention.
    const bare = await tenant(db);
    await db.delete(inboxChannels).where(eq(inboxChannels.workspaceId, bare.workspaceId));
    const empty = await readReceiptHealth(db, bare.actor, READY);
    expect(Object.values(empty.receipts.byStatus).every((value) => value === 0)).toBe(true);
    expect(empty.channels.total).toBe(0);
    expect(empty.checks.find((check) => check.key === 'channelConnected')?.state).toBe('attention');
    expect(empty.overall).toBe('attention');
  });

  it('reads without writing: rows are unchanged and the snapshot is a read-only transaction', async () => {
    const { db } = test;
    const { actor, post } = await tenant(db);
    await post(EARLY_STATUS);
    await drainOne(db);
    const before = await db.select().from(receipts);
    await readReceiptHealth(db, actor, READY);
    expect(await db.select().from(receipts)).toEqual(before);
    await expect(
      db.transaction(async (tx) => tx.execute(sql`delete from inbox_webhook_events`), {
        accessMode: 'read only',
      })
    ).rejects.toThrow();
  });

  it('enforces the admin permission and workspace scope over real membership', async () => {
    const { db } = test;
    const first = await tenant(db, WorkspaceRole.AGENT);
    const second = await tenant(db);
    await first.post(EARLY_STATUS);
    await drainOne(db);
    const app = new Hono<RequestContext>().onError(errorHandler).route(
      '/',
      createReceiptHealthRoutes({
        getSessionUser: async (headers) => {
          const id = headers.get('x-test-user');
          return id ? { id, name: 'Tester', role: 'user' } : null;
        },
        findMembership: async (workspaceId, userId) => {
          const [member] = await db
            .select({ memberId: workspaceMembers.id, role: workspaceMembers.role })
            .from(workspaceMembers)
            .where(
              and(
                eq(workspaceMembers.workspaceId, workspaceId),
                eq(workspaceMembers.userId, userId)
              )
            );
          return member && isWorkspaceRole(member.role)
            ? { memberId: member.memberId, role: member.role }
            : null;
        },
        readReceiptHealth: (actor) => readReceiptHealth(db, actor, READY),
      })
    );
    const request = (workspaceId: string, userId?: string) =>
      app.request(`/api/workspaces/${workspaceId}/inbox/setup`, {
        headers: userId ? { 'x-test-user': userId } : {},
      });

    expect((await request(first.workspaceId)).status).toBe(401);
    expect((await request(first.workspaceId, first.userId)).status).toBe(403);
    await db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.ADMIN })
      .where(eq(workspaceMembers.id, first.memberId));
    const allowed = await request(first.workspaceId, first.userId);
    expect(allowed.status).toBe(200);
    const body = receiptHealthSchema.parse(await allowed.json());
    expect(body.receipts.byStatus.failed).toBe(1);
    // An admin of one workspace sees nothing of another: the response is the same 404 as a missing workspace.
    const cross = await request(second.workspaceId, first.userId);
    expect(cross.status).toBe(404);
    expect((await request('11111111-1111-4111-8111-111111111111', first.userId)).status).toBe(404);
  });

  it('names the bound workspace and an honest verdict: local checks passed, Meta unverified', async () => {
    const { db } = test;
    const { workspaceId, actor } = await tenant(db);
    const health = await readReceiptHealth(db, actor, READY);
    expect(health.workspaceId).toBe(workspaceId);
    expect(health.overall).toBe('local_checks_passed');
    expect(health.providerVerification).toBe('unverified');
    expect(
      health.checks.filter((check) => check.state === 'not_checked').map((c) => c.key)
    ).toEqual(['providerPermissions', 'appReview']);
  });

  it('refuses before reading when the exact user, member, workspace or role does not match', async () => {
    const { db } = test;
    const first = await tenant(db);
    const second = await tenant(db);
    const agent = await tenant(db, WorkspaceRole.AGENT);
    const moderator = await tenant(db, WorkspaceRole.MODERATOR);
    const attempts = [
      { ...first.actor, memberId: second.memberId },
      { ...first.actor, userId: second.userId },
      { ...first.actor, workspaceId: second.workspaceId },
      agent.actor,
      moderator.actor,
      { ...first.actor, memberId: 'not-a-uuid' },
      { ...first.actor, workspaceId: '' },
    ];
    for (const actor of attempts) {
      await expect(readReceiptHealth(db, actor, READY)).rejects.toBeInstanceOf(
        ReceiptHealthRequestError
      );
    }
    await expect(readReceiptHealth(db, first.actor, READY)).resolves.toBeDefined();
  });

  it('refuses a removed member and a workspace being deleted, so a revoked actor reads nothing', async () => {
    const { db } = test;
    const removed = await tenant(db);
    await db
      .update(workspaceMembers)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMembers.id, removed.memberId));
    await expect(readReceiptHealth(db, removed.actor, READY)).rejects.toBeInstanceOf(
      ReceiptHealthRequestError
    );
    const deleting = await tenant(db);
    await db
      .update(workspaces)
      .set({ status: WorkspaceStatus.DELETING })
      .where(eq(workspaces.id, deleting.workspaceId));
    await expect(readReceiptHealth(db, deleting.actor, READY)).rejects.toBeInstanceOf(
      ReceiptHealthRequestError
    );
  });

  it('discards a snapshot whose actor was revoked while the read was in flight', async () => {
    const { db } = test;
    const { workspaceId, userId, memberId, post } = await tenant(db);
    await post(EARLY_STATUS);
    await drainOne(db);
    let revoked = false;
    const app = new Hono<RequestContext>().onError(errorHandler).route(
      '/',
      createReceiptHealthRoutes({
        getSessionUser: async () => ({ id: userId, name: 'Tester', role: 'user' }),
        findMembership: async (id, user) => {
          const [member] = await db
            .select({ memberId: workspaceMembers.id, role: workspaceMembers.role })
            .from(workspaceMembers)
            .where(and(eq(workspaceMembers.workspaceId, id), eq(workspaceMembers.userId, user)));
          return member && isWorkspaceRole(member.role)
            ? { memberId: member.memberId, role: member.role }
            : null;
        },
        // The real read runs first; the actor loses the permission before the response is built.
        readReceiptHealth: async (actor) => {
          const snapshot = await readReceiptHealth(db, actor, READY);
          if (!revoked) {
            revoked = true;
            await db
              .update(workspaceMembers)
              .set({ role: WorkspaceRole.AGENT })
              .where(eq(workspaceMembers.id, memberId));
          }
          return snapshot;
        },
      })
    );
    const response = await app.request(`/api/workspaces/${workspaceId}/inbox/setup`);
    expect(response.status).toBe(403);
    expect(JSON.stringify(await response.json())).not.toContain('receipts');
  });
});

describe('staged actor-bound readiness actual membership and read-only snapshot', () => {
  it('attests only the exact member and scoped health, denies mismatched tenant, and discards revoked actor', async () => {
    const { db } = test;
    const first = await tenant(db);
    const other = await tenant(db);
    await first.post(EARLY_STATUS);
    await drainOne(db);
    const before = await db.select().from(receipts);
    let revoke = false;
    const getSessionUser = async (headers: Headers) => {
      const id = headers.get('x-test-user');
      return id ? { id, name: 'Tester', role: 'user' } : null;
    };
    const { findMembership } = createWorkspacesDependencies(db, getSessionUser);
    const reader = jest.fn(async (actor: typeof first.actor) => {
      const snapshot = await readReceiptHealth(db, actor, READY);
      if (revoke)
        await db
          .update(workspaceMembers)
          .set({ role: WorkspaceRole.AGENT })
          .where(eq(workspaceMembers.id, first.memberId));
      return snapshot;
    });
    const app = new Hono<RequestContext>().onError(errorHandler).route(
      '/',
      createActorBoundReceiptHealthRoutes({
        getSessionUser,
        findMembership,
        readReceiptHealth: reader,
      })
    );
    const post = (workspaceId: string, expectedMemberId: string) =>
      app.request(`/api/workspaces/${workspaceId}/inbox/setup/actor-bound`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-test-user': first.userId },
        body: JSON.stringify({ expectedMemberId }),
      });
    expect((await post(first.workspaceId, other.memberId)).status).toBe(404);
    expect((await post(other.workspaceId, other.memberId)).status).toBe(404);
    expect(reader).not.toHaveBeenCalled();
    const allowed = await post(first.workspaceId, first.memberId);
    expect(allowed.status).toBe(200);
    expect(actorBoundReceiptHealthResponseSchema.parse(await allowed.json())).toMatchObject({
      memberId: first.memberId,
      health: {
        workspaceId: first.workspaceId,
        receipts: { byStatus: { failed: 1 } },
        providerVerification: 'unverified',
      },
    });
    revoke = true;
    const retired = await post(first.workspaceId, first.memberId);
    expect(retired.status).toBe(403);
    expect(JSON.stringify(await retired.json())).not.toContain('receipts');
    expect(await db.select().from(receipts)).toEqual(before);
  });
});
