import { fixturePaymentHistoryActor } from '../utils/paymentHistoryActorFixture';
import {
  IDEMPOTENCY_KEY_HEADER,
  WorkspaceRole,
  derivePaymentStatus,
  paymentHistoryResponseSchema,
  recordLedgerEntryResponseSchema,
  summarizeLedger,
} from '@repo/contracts';
import { orderPaymentEntries, orders, workspaceMembers, type Database } from '@repo/database';
import { and, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { hc } from 'hono/client';

import { createApp, type AppType } from '../../src/app';
import { createOrderPaymentRoutes } from '../../src/modules/orderPayments';
import { readPaymentHistory } from '../../src/modules/orderPayments/readPaymentHistory';
import { recordLedgerEntry } from '../../src/modules/orderPayments/recordLedgerEntry';
import { createOrder, orderTenant, type OrderTenant } from '../utils/orderFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';
import { TEST_USER } from '../utils/workspaceTestApp';

// Synthetic fixture only: a 2 x 10,000 order with 5% tax totals 21,000 minor units. No money moves anywhere.
const ORDER_TOTAL_MINOR = 21_000;

describe('manual payment and refund settlement flow (typed client, real API, real Postgres)', () => {
  let test: TestDatabase;
  let db: Database;
  let tenant: OrderTenant;
  let other: OrderTenant;
  /** The signed-in account's own member row in the other workspace, so it reaches a foreign order as a real member. */
  let crossMemberId: string;
  let orderId: string;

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
    orderId = (await createOrder(db, tenant)).order.id;
    await setStoredRole(tenant, WorkspaceRole.ADMIN);
  });

  /** Changes the role stored for a tenant's member, which the membership lookup and the service both read. */
  async function setStoredRole(target: OrderTenant, role: WorkspaceRole) {
    await db.update(workspaceMembers).set({ role }).where(eq(workspaceMembers.id, target.memberId));
  }

  /** Builds the real app with the real services; membership and role come from the stored member rows. */
  function buildClient(writesEnabled = true) {
    const routes = createOrderPaymentRoutes({
      getSessionUser: async () => ({ ...TEST_USER, id: tenant.userId }),
      findMembership: async (workspaceId) => {
        const memberId =
          workspaceId === tenant.workspaceId
            ? tenant.memberId
            : workspaceId === other.workspaceId
              ? crossMemberId
              : null;
        if (!memberId) return null;
        const [stored] = await db
          .select({ role: workspaceMembers.role })
          .from(workspaceMembers)
          .where(eq(workspaceMembers.id, memberId));
        return { memberId, role: stored!.role as WorkspaceRole };
      },
      recordLedgerEntry: (request) => recordLedgerEntry(db, request),
      readPaymentHistory: (request) => readPaymentHistory(db, request),
      captureHistoryActor: fixturePaymentHistoryActor(db, async () => ({
        ...TEST_USER,
        id: tenant.userId,
      })),
      writesEnabled,
    });
    const app = createApp({
      corsOrigins: [],
      authHandler: new Hono() as never,
      inboxRoutes: new Hono() as never,
      productRoutes: new Hono() as never,
      workspaceRoutes: new Hono() as never,
      orderPaymentRoutes: routes,
    });
    return hc<AppType>('http://localhost', {
      fetch: (input: RequestInfo | URL, init?: RequestInit) =>
        app.request(input instanceof Request ? input : String(input), init),
    });
  }

  type Client = ReturnType<typeof buildClient>;
  type EntryBody = {
    amountMinor: number;
    method: 'upi' | 'cash' | 'cod' | 'bank_transfer' | 'other';
    reference?: string;
  };

  /** Posts a payment or a refund the way the api-client does: path fixes the kind, key goes in the header. */
  function record(
    client: Client,
    kind: 'payments' | 'refunds',
    body: EntryBody,
    key: string,
    scope: { workspaceId: string; orderId: string } = { workspaceId: tenant.workspaceId, orderId }
  ) {
    return client.api.workspaces[':workspaceId'].orders[':orderId'][kind].$post(
      { param: scope, json: body },
      { headers: { [IDEMPOTENCY_KEY_HEADER]: key } }
    );
  }

  /** Reads one page of the history through the typed client. */
  function readHistory(
    client: Client,
    query: { limit?: string; cursor?: string } = {},
    scope: { workspaceId: string; orderId: string } = { workspaceId: tenant.workspaceId, orderId }
  ) {
    return client.api.workspaces[':workspaceId'].orders[':orderId']['payment-history'].$get({
      param: scope,
      query,
    });
  }

  /** The stored ledger rows and order row for the order under test. */
  async function stored() {
    const entries = await db
      .select()
      .from(orderPaymentEntries)
      .where(eq(orderPaymentEntries.orderId, orderId));
    const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
    return { entries, order: order! };
  }

  /** Asserts the stored payment status is exactly what the ledger derives, and the net stays within the total. */
  async function expectLedgerAgreesWithOrder() {
    const { entries, order } = await stored();
    expect(order.paymentStatus).toBe(derivePaymentStatus(order.totalMinor, entries));
    const { netMinor } = summarizeLedger(entries);
    expect(netMinor).toBeGreaterThanOrEqual(0);
    expect(netMinor).toBeLessThanOrEqual(order.totalMinor);
  }

  it('settles an order through advance, balance and partial refund to refunded, and the history matches the stored ledger', async () => {
    const client = buildClient();
    expect(ORDER_TOTAL_MINOR).toBe((await stored()).order.totalMinor);
    expect((await stored()).order.paymentStatus).toBe('unpaid');

    const advance = await record(
      client,
      'payments',
      { amountMinor: 5_000, method: 'upi', reference: 'UPI-ADV-1' },
      'flow-advance'
    );
    expect(advance.status).toBe(201);
    const advanceBody = recordLedgerEntryResponseSchema.parse(await advance.json());
    expect(advanceBody.entry).toMatchObject({
      kind: 'payment',
      amountMinor: 5_000,
      method: 'upi',
      recordedByMemberId: tenant.memberId,
    });
    expect(advanceBody.ledger).toMatchObject({
      paymentStatus: 'partially_paid',
      paidMinor: 5_000,
      refundedMinor: 0,
      netMinor: 5_000,
      remainingMinor: 16_000,
    });

    // Sharing nothing and recording nothing leaves the order exactly as the ledger says; the balance is COD.
    const balance = await record(
      client,
      'payments',
      { amountMinor: 16_000, method: 'cod' },
      'flow-cod'
    );
    expect(balance.status).toBe(201);
    expect(recordLedgerEntryResponseSchema.parse(await balance.json()).ledger).toMatchObject({
      paymentStatus: 'paid',
      netMinor: ORDER_TOTAL_MINOR,
      remainingMinor: 0,
    });

    const partialRefund = await record(
      client,
      'refunds',
      { amountMinor: 6_000, method: 'cash' },
      'flow-refund-1'
    );
    expect(partialRefund.status).toBe(201);
    expect(recordLedgerEntryResponseSchema.parse(await partialRefund.json()).ledger).toMatchObject({
      paymentStatus: 'partially_paid',
      paidMinor: ORDER_TOTAL_MINOR,
      refundedMinor: 6_000,
      netMinor: 15_000,
    });

    const finalRefund = await record(
      client,
      'refunds',
      { amountMinor: 15_000, method: 'bank_transfer' },
      'flow-refund-2'
    );
    expect(finalRefund.status).toBe(201);
    expect(recordLedgerEntryResponseSchema.parse(await finalRefund.json()).ledger).toMatchObject({
      paymentStatus: 'refunded',
      refundedMinor: ORDER_TOTAL_MINOR,
      netMinor: 0,
    });
    await expectLedgerAgreesWithOrder();

    // History: newest first, no evidence text or internals, and it is exactly the stored ledger.
    const history = await readHistory(client);
    expect(history.status).toBe(200);
    expect(history.headers.get('Cache-Control')).toBe('private, no-store');
    const page = paymentHistoryResponseSchema.parse(await history.json());
    const { entries } = await stored();
    expect(page.nextCursor).toBeNull();
    expect(page.items.map((item) => [item.kind, item.amountMinor, item.method])).toEqual([
      ['refund', 15_000, 'bank_transfer'],
      ['refund', 6_000, 'cash'],
      ['payment', 16_000, 'cod'],
      ['payment', 5_000, 'upi'],
    ]);
    expect(new Set(page.items.map((item) => item.id))).toEqual(
      new Set(entries.map((entry) => entry.id))
    );
    expect(JSON.stringify(page)).not.toMatch(
      /UPI-ADV-1|reference|requestHash|idempotencyKey|workspaceId/
    );
  });

  it('pages the history with a cursor and reads it while writes are gated off', async () => {
    const writer = buildClient();
    for (const [index, amountMinor] of [1_000, 2_000, 3_000].entries()) {
      expect(
        (await record(writer, 'payments', { amountMinor, method: 'upi' }, `page-${index}`)).status
      ).toBe(201);
    }
    const reader = buildClient(false);
    const first = paymentHistoryResponseSchema.parse(
      await (await readHistory(reader, { limit: '2' })).json()
    );
    expect(first.items.map((item) => item.amountMinor)).toEqual([3_000, 2_000]);
    expect(first.nextCursor).toBe(first.items[1]!.id);
    const second = paymentHistoryResponseSchema.parse(
      await (await readHistory(reader, { limit: '2', cursor: first.nextCursor! })).json()
    );
    expect(second.items.map((item) => item.amountMinor)).toEqual([1_000]);
    expect(second.nextCursor).toBeNull();
  });

  it('replays an identical retry as 200 with the first entry and writes nothing; the same key with another body is 409', async () => {
    const client = buildClient();
    const body: EntryBody = { amountMinor: 7_000, method: 'upi', reference: 'UPI-RETRY' };
    const first = await record(client, 'payments', body, 'retry-key');
    expect(first.status).toBe(201);
    const original = recordLedgerEntryResponseSchema.parse(await first.json());

    const replay = await record(client, 'payments', body, 'retry-key');
    expect(replay.status).toBe(200);
    const replayed = recordLedgerEntryResponseSchema.parse(await replay.json());
    expect(replayed.entry).toEqual(original.entry);
    expect(replayed.ledger).toEqual(original.ledger);
    expect((await stored()).entries).toHaveLength(1);

    const changed = await record(client, 'payments', { ...body, amountMinor: 7_001 }, 'retry-key');
    expect(changed.status).toBe(409);
    expect(((await changed.json()) as { error: { code: string } }).error.code).toBe(
      'idempotency_conflict'
    );
    expect((await stored()).entries).toHaveLength(1);
  });

  it('refuses an overpayment and a refund above the net paid with 422 on amountMinor and writes nothing', async () => {
    const client = buildClient();
    expect(
      (await record(client, 'payments', { amountMinor: 20_000, method: 'upi' }, 'pre')).status
    ).toBe(201);
    const before = await stored();

    const overpay = await record(
      client,
      'payments',
      { amountMinor: 1_001, method: 'cash' },
      'over'
    );
    expect(overpay.status).toBe(422);
    expect(await overpay.json()).toMatchObject({
      error: { code: 'validation_failed', fields: { amountMinor: expect.any(String) } },
    });
    const overRefund = await record(
      client,
      'refunds',
      { amountMinor: 20_001, method: 'cash' },
      'over-refund'
    );
    expect(overRefund.status).toBe(422);
    expect(await overRefund.json()).toMatchObject({
      error: { fields: { amountMinor: expect.any(String) } },
    });
    // A refused request does not burn its key: the corrected amount is accepted under the same key.
    expect(
      (await record(client, 'payments', { amountMinor: 1_000, method: 'cash' }, 'over')).status
    ).toBe(201);

    const after = await stored();
    expect(after.entries).toHaveLength(before.entries.length + 1);
    expect(after.order.paymentStatus).toBe('paid');
    await expectLedgerAgreesWithOrder();
  });

  it('keeps the gate, tenancy and role rules: 503 gated, 404 foreign order, 403 for an agent refund', async () => {
    const gated = buildClient(false);
    expect(
      (await record(gated, 'payments', { amountMinor: 100, method: 'upi' }, 'gate-1')).status
    ).toBe(503);
    expect((await stored()).entries).toHaveLength(0);

    const client = buildClient();
    const foreignOrder = (await createOrder(db, other)).order.id;
    // A foreign order id under the caller's workspace, and the caller's order under a foreign workspace.
    expect(
      (
        await record(client, 'payments', { amountMinor: 100, method: 'upi' }, 'tenant-1', {
          workspaceId: tenant.workspaceId,
          orderId: foreignOrder,
        })
      ).status
    ).toBe(404);
    expect(
      (await readHistory(client, {}, { workspaceId: tenant.workspaceId, orderId: foreignOrder }))
        .status
    ).toBe(404);
    const foreignRows = await db
      .select()
      .from(orderPaymentEntries)
      .where(and(eq(orderPaymentEntries.orderId, foreignOrder)));
    expect(foreignRows).toHaveLength(0);

    expect(
      (await record(client, 'payments', { amountMinor: 100, method: 'upi' }, 'agent-pay')).status
    ).toBe(201);
    await setStoredRole(tenant, WorkspaceRole.AGENT);
    const refused = await record(
      client,
      'refunds',
      { amountMinor: 100, method: 'upi' },
      'agent-refund'
    );
    expect(refused.status).toBe(403);
    expect((await stored()).entries).toHaveLength(1);
    // Reading is still allowed to the agent role.
    expect((await readHistory(client)).status).toBe(200);
  });

  it('refuses a new payment on a cancelled order but still records a refund of money already received', async () => {
    const client = buildClient();
    expect(
      (await record(client, 'payments', { amountMinor: 8_000, method: 'upi' }, 'term-pay')).status
    ).toBe(201);
    await db.update(orders).set({ status: 'cancelled' }).where(eq(orders.id, orderId));

    const blocked = await record(
      client,
      'payments',
      { amountMinor: 1_000, method: 'upi' },
      'term-pay-2'
    );
    expect(blocked.status).toBe(422);
    expect(await blocked.json()).toMatchObject({
      error: { fields: { orderId: expect.any(String) } },
    });

    const refund = await record(
      client,
      'refunds',
      { amountMinor: 8_000, method: 'upi' },
      'term-refund'
    );
    expect(refund.status).toBe(201);
    expect(recordLedgerEntryResponseSchema.parse(await refund.json()).ledger.paymentStatus).toBe(
      'refunded'
    );
    expect((await stored()).order.status).toBe('cancelled');
    await expectLedgerAgreesWithOrder();
  });

  it('records exactly one entry when the same request races on one key, and never lets racing payments pass the total', async () => {
    const client = buildClient();
    const same = await Promise.all(
      Array.from({ length: 4 }, () =>
        record(client, 'payments', { amountMinor: 4_000, method: 'upi' }, 'race-same')
      )
    );
    expect(same.map((response) => response.status).sort()).toEqual([200, 200, 200, 201]);
    expect((await stored()).entries).toHaveLength(1);

    const racing = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        record(client, 'payments', { amountMinor: 5_000, method: 'cash' }, `race-${index}`)
      )
    );
    const statuses = racing.map((response) => response.status);
    // 21,000 total less the 4,000 already paid leaves room for three 5,000 payments.
    expect(statuses.filter((status) => status === 201)).toHaveLength(3);
    expect(statuses.filter((status) => status === 422)).toHaveLength(3);
    await expectLedgerAgreesWithOrder();
  });
});
