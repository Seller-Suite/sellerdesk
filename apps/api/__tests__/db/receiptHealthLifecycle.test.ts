import { randomUUID } from 'node:crypto';

import {
  WorkspaceRole,
  isWorkspaceRole,
  receiptHealthSchema,
  type ReceiptHealth,
} from '@repo/contracts';
import {
  inboxChannels,
  inboxOutbox as outbox,
  inboxWebhookEvents as receipts,
  workspaceMembers,
  type Database,
} from '@repo/database';
import { and, eq } from 'drizzle-orm';
import { Hono } from 'hono';

import { errorHandler } from '../../src/middleware/errorHandler';
import type { RequestContext } from '../../src/middleware/types';
import { claim, drainOne } from '../../src/modules/inbox/loops/webhookDrain';
import { delivery, send } from '../../src/modules/inbox/messages';
import { createOutbound } from '../../src/modules/inbox/outbound';
import { list } from '../../src/modules/inbox/queries';
import {
  createReceiptHealthRoutes,
  readReceiptHealth,
  type ReadinessConfig,
} from '../../src/modules/inbox/readiness';
import { metaWebhook } from '../../src/webhooks/metaWebhook';
import { actingAs, inboxTenant } from '../utils/inboxFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';
import { envelope, MESSAGE, PROVIDER, signed } from '../utils/webhookFixtures';

const LOCAL_READY: ReadinessConfig = {
  webhookVerifyTokenSet: true,
  appSecretSet: true,
  secretsKeySet: true,
  receiveLoopEnabled: true,
};
// Synthetic text that must never appear in a snapshot: payload, secrets, provider and customer identifiers.
const PAYLOAD_MARKERS = [
  'canary',
  'incoming',
  'wamid',
  '919999999999',
  'alias',
  'Hello',
  'access_token',
];
const EARLY_STATUS = { statuses: [{ id: 'out-canary', status: 'read' }] };
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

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

// Posts synthetic, correctly signed webhooks through the production router for one tenant's channel.
async function tenant(db: Database) {
  const fixture = await inboxTenant(db);
  await db
    .update(workspaceMembers)
    .set({ role: WorkspaceRole.ADMIN })
    .where(eq(workspaceMembers.id, fixture.memberId));
  const [channel] = await db
    .select()
    .from(inboxChannels)
    .where(eq(inboxChannels.id, fixture.channelId));
  const router = metaWebhook({ db, provider: PROVIDER });
  const body = (value: object, field = 'messages') =>
    envelope(channel!.providerIdentityRef, value, field);
  const post = (value: object, field = 'messages') =>
    router.request('/whatsapp', signed(body(value, field)));
  const actor = {
    workspaceId: fixture.workspaceId,
    memberId: fixture.memberId,
    userId: fixture.userId,
  };
  return { ...fixture, actor, route: channel!.providerIdentityRef, post, body, router };
}

// Makes a failed receipt due now, as if its backoff had elapsed.
async function makeDue(db: Database, workspaceId: string) {
  await db
    .update(receipts)
    .set({ nextAttemptAt: new Date(0) })
    .where(eq(receipts.workspaceId, workspaceId));
}

// Expires the lease a crashed worker still holds, as if the process had died and the lease run out.
async function expireLease(db: Database, workspaceId: string) {
  await db
    .update(receipts)
    .set({ lockedUntil: new Date(0) })
    .where(and(eq(receipts.workspaceId, workspaceId), eq(receipts.status, 'processing')));
}

type Counts = { pending: number; processing: number; done: number; failed: number; dead: number };

// Reads one snapshot and keeps it, so every later assertion covers every step of the lifecycle.
function recorder(db: Database, actor: Parameters<typeof readReceiptHealth>[1]) {
  const seen: ReceiptHealth[] = [];
  const snapshot = async (config: ReadinessConfig = LOCAL_READY) => {
    const health = await readReceiptHealth(db, actor, config);
    seen.push(health);
    return health;
  };
  return { seen, snapshot };
}

// The counts a step must show, so a missing or extra receipt is caught exactly.
function expectCounts(health: ReceiptHealth, counts: Counts) {
  expect(health.receipts.byStatus).toEqual(counts);
}

describe('receipt lifecycle diagnostics on real Postgres', () => {
  // Any network call from the readiness or receipt path fails the test instead of reaching a provider.
  const fetchSpy = jest
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('network_forbidden'));
  beforeEach(() => fetchSpy.mockClear());
  afterAll(() => fetchSpy.mockRestore());

  it('refuses unauthenticated and unsupported deliveries before anything is counted', async () => {
    const { db } = test;
    const { actor, router, body, workspaceId } = await tenant(db);
    const { snapshot } = recorder(db, actor);
    const payload = body({ messages: [MESSAGE] });
    const forged = signed(payload.replace('Hello', 'Hello!'));

    const tampered = await router.request('/whatsapp', { ...forged, body: payload });
    const unsigned = await router.request('/whatsapp', { method: 'POST', body: payload });
    const instagram = await router.request('/instagram', signed(payload));

    expect([tampered.status, unsigned.status]).toEqual([401, 401]);
    expect(instagram.status).toBe(503);
    expect(
      await db.select().from(receipts).where(eq(receipts.workspaceId, workspaceId))
    ).toHaveLength(0);
    const health = await snapshot();
    expectCounts(health, { pending: 0, processing: 0, done: 0, failed: 0, dead: 0 });
    expect(health.receipts.oldestUnfinishedAgeSeconds).toBeNull();
  });

  it('counts exact pending, crashed, restarted, retried, failed and dead receipts at every step', async () => {
    const { db } = test;
    const { actor, post, workspaceId } = await tenant(db);
    const { seen, snapshot } = recorder(db, actor);

    // A signed delivery is persisted once, and a replay of it adds nothing.
    await post({ messages: [MESSAGE] });
    await post({ messages: [MESSAGE] });
    expectCounts(await snapshot(), { pending: 1, processing: 0, done: 0, failed: 0, dead: 0 });

    // The worker dies holding its lease: the receipt reads as processing and stays unavailable.
    expect(await claim(db)).toBeDefined();
    expectCounts(await snapshot(), { pending: 0, processing: 1, done: 0, failed: 0, dead: 0 });
    expect(await drainOne(db)).toBe(false);

    // After a restart, the expired lease is reclaimed exactly once and the receipt completes.
    await expireLease(db, workspaceId);
    expect(await drainOne(db)).toBe(true);
    expectCounts(await snapshot(), { pending: 0, processing: 0, done: 1, failed: 0, dead: 0 });

    // An early status cannot be matched, so the real drain holds it as a failed receipt with a closed code.
    await post(EARLY_STATUS);
    expect(await drainOne(db)).toBe(true);
    const failed = await snapshot();
    expectCounts(failed, { pending: 0, processing: 0, done: 1, failed: 1, dead: 0 });
    expect(failed.receipts.failedByError.status_held).toBe(1);

    // A retry that crashes mid-flight shows as processing again, then fails again after the restart.
    await makeDue(db, workspaceId);
    expect(await claim(db)).toBeDefined();
    expectCounts(await snapshot(), { pending: 0, processing: 1, done: 1, failed: 0, dead: 0 });
    await expireLease(db, workspaceId);
    expect(await drainOne(db)).toBe(true);
    const retried = await snapshot();
    expectCounts(retried, { pending: 0, processing: 0, done: 1, failed: 1, dead: 0 });
    expect(retried.receipts.failedByError.status_held).toBe(1);

    // Bounded retries end in a parked dead receipt, which turns the verdict to attention.
    for (
      let attempt = 0;
      attempt < 8 && (await snapshot()).receipts.byStatus.dead === 0;
      attempt += 1
    ) {
      await makeDue(db, workspaceId);
      await drainOne(db);
    }
    const dead = await snapshot();
    expectCounts(dead, { pending: 0, processing: 0, done: 1, failed: 0, dead: 1 });
    expect(dead.receipts.deadByError.status_held).toBe(1);
    expect(dead.recentDead).toMatchObject([
      { source: 'whatsapp', eventType: 'message_status', errorCode: 'status_held', attempts: 6 },
    ]);
    expect(dead.overall).toBe('attention');

    // A replay of a finished delivery is deduplicated: nothing new is counted.
    await post({ messages: [MESSAGE] });
    expect(await drainOne(db)).toBe(false);
    expectCounts(await snapshot(), { pending: 0, processing: 0, done: 1, failed: 0, dead: 1 });
    expect(await db.select().from(receipts)).toHaveLength(2);

    // Nothing in the whole lifecycle reached a network or claimed a provider check was made.
    expect(fetchSpy).not.toHaveBeenCalled();
    for (const health of seen) {
      expect(receiptHealthSchema.safeParse(health).success).toBe(true);
      expect(health.workspaceId).toBe(workspaceId);
      expect(health.providerVerification).toBe('unverified');
      expect(health.overall).not.toBe('ready');
      for (const key of ['providerPermissions', 'appReview'] as const) {
        expect(health.checks.find((check) => check.key === key)?.state).toBe('not_checked');
      }
    }
  });

  it('fails closed: any missing local requirement is attention, and Meta unchecked is local_checks_passed, never ready', async () => {
    const { db } = test;
    const { actor } = await tenant(db);
    const { snapshot } = recorder(db, actor);
    const missing: (keyof ReadinessConfig)[] = [
      'webhookVerifyTokenSet',
      'appSecretSet',
      'secretsKeySet',
      'receiveLoopEnabled',
    ];
    for (const key of missing) {
      const health = await snapshot({ ...LOCAL_READY, [key]: false });
      expect(health.overall).toBe('attention');
      expect(health.providerVerification).toBe('unverified');
    }
    // With every local check passing and no live check, the strongest claim is local_checks_passed.
    const health = await snapshot();
    expect(health.overall).toBe('local_checks_passed');
    expect(health.providerVerification).toBe('unverified');
  });

  it('keeps outbound outbox retries out of the receipt counts and out of the body', async () => {
    const { db } = test;
    const { actor, post, workspaceId, memberId } = await tenant(db);
    const { snapshot } = recorder(db, actor);
    await post({ messages: [MESSAGE] });
    await drainOne(db);
    const conversationId = (await list(workspaceId, db, actingAs(memberId))).items[0]!.conversation
      .id;
    const message = await send(workspaceId, db, {
      conversationId,
      ...actingAs(memberId),
      clientMessageId: randomUUID(),
      kind: 'text',
      isPrivate: false,
      content: 'outbound-canary-text',
    });
    // A provider-accepted send that later failed is the only kind a retry may be queued for.
    await delivery(workspaceId, db, message.id, 'sent', 'first');
    await delivery(workspaceId, db, message.id, 'failed', 'first', 'late');
    await createOutbound(true).retryMessage(workspaceId, db, {
      conversationId,
      messageId: message.id,
      ...actingAs(memberId),
      acknowledgeDuplicate: false,
      content: { kind: 'text', content: 'outbound-canary-text' },
    });
    // A genuine failed outbound send with provider text must not surface in the receipt snapshot.
    await db
      .update(outbox)
      .set({ status: 'failed', lastErrorCode: 'outbox-canary 919999999999' })
      .where(eq(outbox.workspaceId, workspaceId));
    expect(
      await db.select().from(outbox).where(eq(outbox.workspaceId, workspaceId))
    ).not.toHaveLength(0);

    const health = await snapshot();
    expectCounts(health, { pending: 0, processing: 0, done: 1, failed: 0, dead: 0 });
    const text = JSON.stringify(health);
    for (const marker of [
      ...PAYLOAD_MARKERS,
      'outbound-canary-text',
      'outbox-canary',
      message.id,
    ]) {
      expect(text).not.toContain(marker);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('serves the same redacted aggregate to the exact current actor, and never any identifier or payload', async () => {
    const { db } = test;
    const first = await tenant(db);
    const second = await tenant(db);
    await first.post({ messages: [MESSAGE] });
    await first.post(EARLY_STATUS);
    await drainOne(db);
    await drainOne(db);
    await second.post(EARLY_STATUS);
    await drainOne(db);
    const rows = await db.select().from(receipts);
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
        readReceiptHealth: (actor) => readReceiptHealth(db, actor, LOCAL_READY),
      })
    );

    const response = await app.request(`/api/workspaces/${first.workspaceId}/inbox/setup`, {
      headers: { 'x-test-user': first.userId },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const text = await response.text();
    const body = receiptHealthSchema.parse(JSON.parse(text));
    expect(body.workspaceId).toBe(first.workspaceId);
    // Only this workspace's two receipts are counted, never the other tenant's failed one.
    expectCounts(body, { pending: 0, processing: 0, done: 1, failed: 1, dead: 0 });
    expect(body.providerVerification).toBe('unverified');

    const identifiers = [
      ...rows.flatMap((row) => [row.id, row.idempotencyKey, row.providerEventRef, row.channelId]),
      first.route,
      first.channelId,
      first.memberId,
      first.userId,
      second.workspaceId,
      second.memberId,
      second.userId,
    ];
    for (const marker of [...PAYLOAD_MARKERS, ...identifiers]) {
      expect(text).not.toContain(marker);
    }
    expect(text.match(UUID)).toEqual([first.workspaceId]);

    // Another workspace's admin identity is refused with the same answer as a missing workspace.
    const cross = await app.request(`/api/workspaces/${second.workspaceId}/inbox/setup`, {
      headers: { 'x-test-user': first.userId },
    });
    expect(cross.status).toBe(404);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
