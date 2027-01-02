import { fixturePaymentHistoryActor } from '../utils/paymentHistoryActorFixture';
import { WorkspaceRole, summarizeLedger } from '@repo/contracts';
import {
  orderPaymentEntries,
  orders,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { eq, inArray } from 'drizzle-orm';
import { Hono } from 'hono';

import { createApp } from '../../src/app';
import { createOrderPaymentRoutes } from '../../src/modules/orderPayments';
import { readPaymentHistory } from '../../src/modules/orderPayments/readPaymentHistory';
import { recordLedgerEntry } from '../../src/modules/orderPayments/recordLedgerEntry';
import { TEST_USER } from '../utils/workspaceTestApp';
import { createOrder, orderTenant, type OrderTenant } from '../utils/orderFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

describe('payment and refund endpoints (real Postgres)', () => {
  let test: TestDatabase;
  let db: Database;
  let tenant: OrderTenant;
  let other: OrderTenant;
  /** The signed-in account's own member row in the other workspace, so it reaches a foreign order as a real member. */
  let crossMemberId: string;
  let orderId: string;
  let role: WorkspaceRole;

  beforeAll(async () => {
    test = await createTestDatabase();
    db = test.db;
  });
  afterAll(async () => {
    await test?.dispose();
  });
  beforeEach(async () => {
    await test.truncateAll();
    tenant = await orderTenant(db);
    other = await orderTenant(db);
    const [cross] = await db
      .insert(workspaceMembers)
      .values({
        workspaceId: other.workspaceId,
        displayName: 'TEST-ONLY Cross Member',
        role: WorkspaceRole.ADMIN,
        userId: tenant.userId,
        joinedAt: new Date(0),
      })
      .returning({ id: workspaceMembers.id });
    crossMemberId = cross!.id;
    // 2 x 10,000 plus 5% tax: the total is 21,000 minor units.
    orderId = (await createOrder(db, tenant)).order.id;
    await setActingRole(WorkspaceRole.ADMIN);
  });

  /** Sets the role the session claims and the role stored for both tenants' members, which the service trusts. */
  async function setActingRole(next: WorkspaceRole) {
    role = next;
    await db
      .update(workspaceMembers)
      .set({ role: next })
      .where(inArray(workspaceMembers.id, [tenant.memberId, crossMemberId]));
  }

  /** Builds the app with the real service; the session member is the tenant's or the other tenant's. */
  function buildApp(writesEnabled = true, userId = tenant.userId) {
    const routes = createOrderPaymentRoutes({
      getSessionUser: async () => ({ ...TEST_USER, id: userId }),
      findMembership: async (workspaceId) => {
        const memberId =
          workspaceId === tenant.workspaceId
            ? tenant.memberId
            : workspaceId === other.workspaceId
              ? crossMemberId
              : null;
        return memberId ? { memberId, role } : null;
      },
      recordLedgerEntry: (request) => recordLedgerEntry(db, request),
      readPaymentHistory: (request) => readPaymentHistory(db, request),
      captureHistoryActor: fixturePaymentHistoryActor(db, async () => ({
        ...TEST_USER,
        id: userId,
      })),
      writesEnabled,
    });
    return createApp({
      corsOrigins: [],
      authHandler: new Hono() as never,
      inboxRoutes: new Hono() as never,
      productRoutes: new Hono() as never,
      workspaceRoutes: new Hono() as never,
      orderPaymentRoutes: routes,
    });
  }

  /** Posts a payment or refund for an order in a workspace. */
  function send(
    app: ReturnType<typeof buildApp>,
    kind: 'payments' | 'refunds',
    body: unknown,
    key = 'key-' + Math.random().toString(36).slice(2),
    target: { workspaceId?: string; orderId?: string } = {}
  ) {
    const path = `/api/workspaces/${target.workspaceId ?? tenant.workspaceId}/orders/${target.orderId ?? orderId}/${kind}`;
    return app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify(body),
    });
  }

  /** Reads the stored ledger rows and order for the tenant's order. */
  async function snapshot() {
    const entries = await db
      .select()
      .from(orderPaymentEntries)
      .where(eq(orderPaymentEntries.orderId, orderId));
    const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
    return { entries, order: order! };
  }

  const PAY = { amountMinor: 5000, method: 'upi', reference: 'UPI-1' };

  it('gated off: answers 503 for every role and writes nothing', async () => {
    const before = await snapshot();
    for (const gatedRole of Object.values(WorkspaceRole)) {
      await setActingRole(gatedRole);
      const app = buildApp(false);
      expect((await send(app, 'payments', PAY)).status).toBe(503);
      expect((await send(app, 'refunds', PAY)).status).toBe(
        role === 'owner' || role === 'admin' ? 503 : 403
      );
    }
    const after = await snapshot();
    expect(after.entries).toHaveLength(0);
    expect(after.order.paymentStatus).toBe(before.order.paymentStatus);
    expect(after.order.updatedAt).toEqual(before.order.updatedAt);
  });

  it('records a payment then a refund with the session member as the actor', async () => {
    const app = buildApp();
    const paid = await send(app, 'payments', PAY);
    expect(paid.status).toBe(201);
    const body = await paid.json();
    expect(body.entry).toMatchObject({
      kind: 'payment',
      amountMinor: 5000,
      recordedByMemberId: tenant.memberId,
    });
    expect(body.ledger).toMatchObject({
      paymentStatus: 'partially_paid',
      netMinor: 5000,
      remainingMinor: 16_000,
    });
    expect(JSON.stringify(body)).not.toMatch(/requestHash|idempotencyKey|workspaceId/);

    const refunded = await send(app, 'refunds', { amountMinor: 5000, method: 'cash' });
    expect(refunded.status).toBe(201);
    expect((await refunded.json()).ledger.paymentStatus).toBe('refunded');
    await expect(snapshot()).resolves.toMatchObject({ order: { paymentStatus: 'refunded' } });
  });

  it('reads a private, bounded, newest-first monetary history including refunds with writes disabled', async () => {
    const app = buildApp();
    const path = `/api/workspaces/${tenant.workspaceId}/orders/${orderId}/payment-history`;
    expect(await (await buildApp(false).request(path)).json()).toEqual({
      items: [],
      nextCursor: null,
    });

    const paid = await send(app, 'payments', PAY, 'history-payment');
    expect(paid.status).toBe(201);
    const refunded = await send(
      app,
      'refunds',
      { amountMinor: 1000, method: 'cash' },
      'history-refund'
    );
    expect(refunded.status).toBe(201);
    const before = await snapshot();
    const [latest, oldest] = [...before.entries].sort(
      (a, b) => b.recordedAt.getTime() - a.recordedAt.getTime() || b.id.localeCompare(a.id)
    );
    await setActingRole(WorkspaceRole.AGENT);
    const gated = buildApp(false);
    const first = await gated.request(path + '?limit=1');
    expect(first.status).toBe(200);
    expect(first.headers.get('Cache-Control')).toBe('private, no-store');
    const firstBody = await first.json();
    expect(firstBody).toEqual({
      items: [
        {
          id: latest!.id,
          kind: latest!.kind,
          amountMinor: latest!.amountMinor,
          method: latest!.method,
          recordedByMemberId: tenant.memberId,
          recordedAt: latest!.recordedAt.toISOString(),
        },
      ],
      nextCursor: latest!.id,
    });
    const second = await gated.request(path + '?limit=1&cursor=' + firstBody.nextCursor);
    expect(await second.json()).toEqual({
      items: [
        {
          id: oldest!.id,
          kind: oldest!.kind,
          amountMinor: oldest!.amountMinor,
          method: oldest!.method,
          recordedByMemberId: tenant.memberId,
          recordedAt: oldest!.recordedAt.toISOString(),
        },
      ],
      nextCursor: null,
    });
    expect(JSON.stringify(firstBody)).not.toMatch(
      /reference|requestHash|idempotencyKey|workspaceId/
    );
    expect((await gated.request(path.replace(tenant.workspaceId, other.workspaceId))).status).toBe(
      404
    );

    const otherOrder = (await createOrder(db, other)).order.id;
    expect(
      (
        await gated.request(
          path.replace(tenant.workspaceId, other.workspaceId).replace(orderId, otherOrder) +
            '?cursor=' +
            firstBody.nextCursor
        )
      ).status
    ).toBe(422);
    expect(
      (await gated.request(path + '?cursor=66666666-6666-4666-8666-666666666666')).status
    ).toBe(422);
    expect(await snapshot()).toEqual(before);

    // The fake middleware still claims membership, but the service checks the live stored membership.
    await db
      .update(workspaceMembers)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMembers.id, tenant.memberId));
    expect((await gated.request(path)).status).toBe(403);
  });

  it('breaks recorded-time ties by UUID and rejects a cursor from another order in the same workspace', async () => {
    const tiedTime = new Date('2026-12-01T10:00:00.000Z');
    const lowId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const highId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    for (const id of [lowId, highId]) {
      await db.insert(orderPaymentEntries).values({
        id,
        workspaceId: tenant.workspaceId,
        orderId,
        kind: 'payment',
        amountMinor: 100,
        method: 'cash',
        recordedByMemberId: tenant.memberId,
        idempotencyKey: 'tie-' + id,
        requestHash: 'a'.repeat(64),
        recordedAt: tiedTime,
      });
    }
    const app = buildApp(false);
    const path = `/api/workspaces/${tenant.workspaceId}/orders/${orderId}/payment-history`;
    const first = await app.request(path + '?limit=1');
    expect(await first.json()).toMatchObject({ items: [{ id: highId }], nextCursor: highId });
    const second = await app.request(path + '?limit=1&cursor=' + highId);
    expect(await second.json()).toMatchObject({ items: [{ id: lowId }], nextCursor: null });
    const differentOrder = (await createOrder(db, tenant)).order.id;
    expect(
      (await app.request(path.replace(orderId, differentOrder) + '?cursor=' + highId)).status
    ).toBe(422);
  });

  it('keeps refunds to owner and admin and payments to every current role', async () => {
    await send(buildApp(), 'payments', { amountMinor: 20_000, method: 'cash' });
    for (const memberRole of [WorkspaceRole.AGENT, WorkspaceRole.MODERATOR]) {
      await setActingRole(memberRole);
      expect((await send(buildApp(), 'refunds', PAY)).status).toBe(403);
    }
    await setActingRole(WorkspaceRole.AGENT);
    expect((await send(buildApp(), 'payments', { amountMinor: 1000, method: 'cod' })).status).toBe(
      201
    );
    await setActingRole(WorkspaceRole.OWNER);
    expect((await send(buildApp(), 'refunds', PAY)).status).toBe(201);
    expect((await snapshot()).entries).toHaveLength(3);
  });

  it('trusts the stored role, not the session claim: a stale admin claim cannot refund, a removed member or deleting workspace is refused', async () => {
    const app = buildApp();
    expect((await send(app, 'payments', { amountMinor: 8000, method: 'cash' }, 'p1')).status).toBe(
      201
    );
    expect((await send(app, 'refunds', { amountMinor: 1000, method: 'cash' }, 'r1')).status).toBe(
      201
    );
    // The session middleware still says admin, but the stored role was downgraded after sign-in.
    await db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.AGENT })
      .where(eq(workspaceMembers.id, tenant.memberId));
    const refused = await send(app, 'refunds', { amountMinor: 1000, method: 'cash' }, 'r2');
    expect(refused.status).toBe(403);
    expect((await refused.json()).error.code).toBe('forbidden');
    const replayRefused = await send(app, 'refunds', { amountMinor: 1000, method: 'cash' }, 'r1');
    expect(replayRefused.status).toBe(403);
    // A payment is still within the agent role, and replays the original entry.
    expect((await send(app, 'payments', { amountMinor: 8000, method: 'cash' }, 'p1')).status).toBe(
      200
    );
    expect((await snapshot()).entries).toHaveLength(2);

    await db
      .update(workspaceMembers)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMembers.id, tenant.memberId));
    expect((await send(app, 'payments', { amountMinor: 100, method: 'cash' }, 'p2')).status).toBe(
      403
    );
    await db
      .update(workspaceMembers)
      .set({ removedAt: null, role: WorkspaceRole.ADMIN })
      .where(eq(workspaceMembers.id, tenant.memberId));
    await db
      .update(workspaces)
      .set({ status: 'deleting' })
      .where(eq(workspaces.id, tenant.workspaceId));
    expect((await send(app, 'payments', { amountMinor: 100, method: 'cash' }, 'p3')).status).toBe(
      403
    );
    expect((await send(app, 'refunds', { amountMinor: 100, method: 'cash' }, 'r3')).status).toBe(
      403
    );
    expect((await snapshot()).entries).toHaveLength(2);
  });

  it.each([
    ['cancelled', { status: 'cancelled' as const }],
    [
      'returned',
      {
        status: 'returned' as const,
        fulfilmentStatus: 'delivered' as const,
        returnStatus: 'received' as const,
      },
    ],
  ])(
    'on a %s order: a new payment is 422 with no entry, a refund of recorded funds is 201',
    async (_status, change) => {
      const app = buildApp();
      await send(app, 'payments', { amountMinor: 8000, method: 'cash' });
      await db.update(orders).set(change).where(eq(orders.id, orderId));
      const refused = await send(app, 'payments', { amountMinor: 1000, method: 'cash' });
      expect(refused.status).toBe(422);
      expect((await refused.json()).error).toMatchObject({
        code: 'validation_failed',
        fields: { orderId: expect.any(String) },
      });
      expect((await snapshot()).entries).toHaveLength(1);
      const refunded = await send(app, 'refunds', { amountMinor: 8000, method: 'cash' });
      expect(refunded.status).toBe(201);
      expect((await refunded.json()).ledger.paymentStatus).toBe('refunded');
      const tooMuch = await send(app, 'refunds', { amountMinor: 1, method: 'cash' });
      expect(tooMuch.status).toBe(422);
      expect((await snapshot()).entries).toHaveLength(2);
    }
  );

  it('refuses fresh writes and same-key replays when membership belongs to a different session account', async () => {
    const body = { amountMinor: 1000, method: 'cash' };
    const legitimate = buildApp();
    // The fake middleware still claims the original member; the actual signed-in user is different.
    const mismatched = buildApp(true, other.userId);
    const initial = await send(mismatched, 'payments', body, 'session-actor');
    expect(initial.status).toBe(403);
    expect((await snapshot()).entries).toHaveLength(0);
    const created = await send(legitimate, 'payments', body, 'session-actor');
    expect(created.status).toBe(201);
    const replay = await send(mismatched, 'payments', body, 'session-actor');
    expect(replay.status).toBe(403);
    expect(JSON.stringify(await replay.json())).not.toContain('session-actor');
    expect((await send(legitimate, 'payments', body, 'session-actor')).status).toBe(200);
    expect((await snapshot()).entries).toHaveLength(1);
  });

  it('answers a replay with 200 and the original entry, and a changed request with 409', async () => {
    const app = buildApp();
    const first = await (await send(app, 'payments', PAY, 'replay-key')).json();
    const replay = await send(app, 'payments', PAY, 'replay-key');
    expect(replay.status).toBe(200);
    expect((await replay.json()).entry).toEqual(first.entry);
    const changed = await send(app, 'payments', { ...PAY, amountMinor: 5001 }, 'replay-key');
    expect(changed.status).toBe(409);
    expect((await changed.json()).error.code).toBe('idempotency_conflict');
    const asRefund = await send(app, 'refunds', PAY, 'replay-key');
    expect(asRefund.status).toBe(409);
    expect((await snapshot()).entries).toHaveLength(1);
  });

  it('answers overpayment and a refund beyond the net paid with 422 validation failures', async () => {
    const app = buildApp();
    await send(app, 'payments', { amountMinor: 20_000, method: 'upi' });
    const over = await send(app, 'payments', { amountMinor: 1001, method: 'upi' });
    expect(over.status).toBe(422);
    expect((await over.json()).error).toMatchObject({
      code: 'validation_failed',
      fields: { amountMinor: expect.any(String) },
    });
    const beyond = await send(app, 'refunds', { amountMinor: 20_001, method: 'upi' });
    expect(beyond.status).toBe(422);
    expect((await beyond.json()).error.fields).toHaveProperty('amountMinor');
    expect((await snapshot()).entries).toHaveLength(1);
  });

  it('answers another workspace, a foreign order and a missing order with the same 404 and no side effects', async () => {
    const app = buildApp();
    const foreignOrderPath = await send(app, 'payments', PAY, 'k1', {
      workspaceId: other.workspaceId,
    });
    const missing = await send(app, 'payments', PAY, 'k2', {
      orderId: '6d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
    });
    const notMember = await send(app, 'payments', PAY, 'k3', {
      workspaceId: '7d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
    });
    expect(foreignOrderPath.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(await foreignOrderPath.json()).toEqual(await missing.json());
    expect(notMember.status).toBe(404);
    expect((await snapshot()).entries).toHaveLength(0);
    // A refused key is not burned.
    expect((await send(app, 'payments', PAY, 'k1')).status).toBe(201);
  });

  it('ignores client-supplied status, tenant and actor: they are rejected before any write', async () => {
    const app = buildApp();
    for (const extra of [
      { paymentStatus: 'paid' },
      { workspaceId: other.workspaceId },
      { recordedByMemberId: other.memberId },
      { kind: 'refund' },
    ]) {
      expect((await send(app, 'payments', { ...PAY, ...extra })).status).toBe(422);
    }
    expect((await snapshot()).entries).toHaveLength(0);
  });

  it('keeps the ledger exact when payments race over HTTP', async () => {
    const app = buildApp();
    const responses = await Promise.all(
      Array.from({ length: 8 }, () => send(app, 'payments', { amountMinor: 5000, method: 'upi' }))
    );
    const statuses = responses.map((response) => response.status).sort();
    expect(statuses.filter((status) => status === 201)).toHaveLength(4);
    expect(statuses.filter((status) => status === 422)).toHaveLength(4);
    const { entries, order } = await snapshot();
    expect(summarizeLedger(entries).netMinor).toBe(20_000);
    expect(order.paymentStatus).toBe('partially_paid');
  });

  it('records once when one key races over HTTP', async () => {
    const app = buildApp();
    const responses = await Promise.all(
      Array.from({ length: 6 }, () => send(app, 'payments', PAY, 'same-key'))
    );
    const statuses = responses.map((response) => response.status).sort();
    expect(statuses).toEqual([200, 200, 200, 200, 200, 201]);
    expect((await snapshot()).entries).toHaveLength(1);
  });
});
