import { randomUUID } from 'node:crypto';

import { WorkspaceRole, permissionsForRole, type Permission } from '@repo/contracts';
import {
  orderItems,
  orderPaymentEntries,
  orders,
  productVariants,
  products,
  stockMovements,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { and, eq, sql } from 'drizzle-orm';
import { Hono } from 'hono';

import { cancelOrder } from '../../src/modules/orders/cancelOrder';
import { confirmOrder } from '../../src/modules/orders/confirmOrder';
import { OrderRequestError } from '../../src/modules/orders/errors';
import { getOrder, listOrders } from '../../src/modules/orders/readOrders';
import { createOrderRoutes } from '../../src/modules/orders/routes';
import type { CancelOrderRequest } from '../../src/modules/orders/types';
import { addPaymentEntry, buildOrder, orderTenant, type OrderTenant } from '../utils/orderFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';
import { UNUSED_FULFILMENT_STEPS } from '../utils/fulfilmentRouteStubs';

const AGENT = permissionsForRole(WorkspaceRole.AGENT);

type LineSpec = { quantity: number; variantId?: string };

describe('order cancellation and stock release (real Postgres)', () => {
  let test: TestDatabase;
  let db: Database;
  let tenant: OrderTenant;
  let other: OrderTenant;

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
  });

  /** Adds another variant with the given stock to the tenant's product. */
  async function addVariant(owner: OrderTenant, onHand: number) {
    const [variant] = await db
      .insert(productVariants)
      .values({
        workspaceId: owner.workspaceId,
        productId: owner.productId,
        sku: 'EXTRA-' + randomUUID().slice(0, 8),
        label: 'L / Red',
        salePriceMinor: 10_000,
        taxBasisPoints: 500,
        onHand,
      })
      .returning();
    return variant!.id;
  }

  /** Inserts a new order whose lines point at the given variants (default: the tenant's own). */
  async function placeOrder(owner: OrderTenant, lines: LineSpec[]) {
    const built = buildOrder(owner, lines);
    return db.transaction(async (tx) => {
      const rows = await tx.execute<{ allocate_order_sequence: number }>(
        sql`select allocate_order_sequence(${owner.workspaceId}::uuid)`
      );
      const [order] = await tx
        .insert(orders)
        .values({ ...built.order, orderSequence: rows[0]!.allocate_order_sequence })
        .returning();
      const items = built
        .items(order!.id)
        .map((item, index) => ({ ...item, variantId: lines[index]!.variantId ?? owner.variantId }));
      await tx.insert(orderItems).values(items);
      return order!.id;
    });
  }

  /** Places an order and confirms it, so its stock is reserved through the real service. */
  async function placeConfirmedOrder(
    lines: LineSpec[],
    owner: OrderTenant = tenant
  ): Promise<string> {
    const orderId = await placeOrder(owner, lines);
    await confirmOrder(db, {
      workspaceId: owner.workspaceId,
      memberId: owner.memberId,
      permissions: AGENT,
      orderId,
    });
    return orderId;
  }

  /** A cancel request as the route would build it for the tenant's member. */
  function request(
    orderId: string,
    overrides: Partial<CancelOrderRequest> = {},
    owner: OrderTenant = tenant
  ): CancelOrderRequest {
    return {
      workspaceId: owner.workspaceId,
      memberId: owner.memberId,
      permissions: AGENT,
      orderId,
      ...overrides,
    };
  }

  /** The stock level of a variant, read straight from the table. */
  async function level(variantId: string) {
    const [row] = await db
      .select({
        onHand: productVariants.onHand,
        reserved: productVariants.reserved,
        version: productVariants.version,
      })
      .from(productVariants)
      .where(eq(productVariants.id, variantId));
    return row!;
  }

  /** Every ledger row of the database. */
  function movements() {
    return db.select().from(stockMovements);
  }

  /** The ledger rows of one kind. */
  async function movementsOfKind(kind: 'reserve' | 'release') {
    return db.select().from(stockMovements).where(eq(stockMovements.kind, kind));
  }

  /** The stored states and version of an order. */
  async function orderState(orderId: string) {
    const [row] = await db
      .select({
        status: orders.status,
        paymentStatus: orders.paymentStatus,
        fulfilmentStatus: orders.fulfilmentStatus,
        returnStatus: orders.returnStatus,
        version: orders.version,
      })
      .from(orders)
      .where(eq(orders.id, orderId));
    return row!;
  }

  /** The line (order item) ids of an order. */
  async function lineIds(orderId: string) {
    const rows = await db
      .select({ id: orderItems.id })
      .from(orderItems)
      .where(eq(orderItems.orderId, orderId))
      .orderBy(orderItems.position);
    return rows.map((row) => row.id);
  }

  /** The error a refused cancellation threw, as its kind and fields. */
  async function refusal(promise: Promise<unknown>) {
    try {
      await promise;
    } catch (error) {
      if (error instanceof OrderRequestError) {
        return { kind: error.kind, fields: error.fields };
      }
      throw error;
    }
    throw new Error('Expected the request to be refused.');
  }

  /** Asserts the ledger explains every reservation: per variant, reserved equals reserve rows minus release rows. */
  async function expectLedgerMatchesReserved(variantIds: string[]) {
    for (const variantId of variantIds) {
      const [sums] = await db
        .select({
          reserved: sql<number>`coalesce(sum(${stockMovements.quantity}) filter (where ${stockMovements.kind} = 'reserve'), 0)::int`,
          released: sql<number>`coalesce(sum(${stockMovements.quantity}) filter (where ${stockMovements.kind} = 'release'), 0)::int`,
        })
        .from(stockMovements)
        .where(eq(stockMovements.variantId, variantId));
      expect((await level(variantId)).reserved).toBe(sums!.reserved - sums!.released);
    }
  }

  /** Asserts a failed transaction left no open transaction or ungranted lock behind. */
  async function expectNoLeakedTransactions() {
    const open = await db.execute<{ total: number }>(
      sql`select count(*)::int as total from pg_stat_activity where datname = current_database() and state like 'idle in transaction%'`
    );
    expect(open[0]!.total).toBe(0);
    const locked = await db.execute<{ total: number }>(
      sql`select count(*)::int as total from pg_locks where locktype = 'transactionid' and not granted`
    );
    expect(locked[0]!.total).toBe(0);
  }

  /** Resolves once at least `count` sessions of this database are blocked waiting for a row or transaction lock. */
  async function waitForBlockedSessions(count: number) {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const rows = await db.execute<{ blocked: number }>(
        sql`select count(*)::int as blocked from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`
      );
      if (rows[0]!.blocked >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`Fewer than ${count} sessions became blocked on a lock.`);
  }

  /** Runs `work` inside a transaction that stays open until `release` is called; resolves `ready` once `work` is done. */
  function holdTransaction(
    work: (tx: Parameters<Parameters<Database['transaction']>[0]>[0]) => Promise<void>
  ) {
    let release!: () => void;
    let signalReady!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const ready = new Promise<void>((resolve) => (signalReady = resolve));
    const finished = db.transaction(async (tx) => {
      await work(tx);
      signalReady();
      await gate;
    });
    return { ready, release, finished };
  }

  /** Forces an order into a stored status and fulfilment/return state the services cannot yet produce. */
  async function forceState(
    orderId: string,
    state: Partial<Pick<typeof orders.$inferInsert, 'status' | 'fulfilmentStatus' | 'returnStatus'>>
  ) {
    await db.update(orders).set(state).where(eq(orders.id, orderId));
  }

  describe('the transition', () => {
    it('cancels a new order without inventing a release or touching stock', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 3 }]);
      const before = await level(tenant.variantId);
      const result = await cancelOrder(db, request(orderId));

      expect(result.replayed).toBe(false);
      expect(result.order).toMatchObject({
        id: orderId,
        status: 'cancelled',
        paymentStatus: 'unpaid',
        fulfilmentStatus: 'unfulfilled',
        returnStatus: 'none',
      });
      expect(await orderState(orderId)).toMatchObject({ status: 'cancelled', version: 2 });
      expect(await level(tenant.variantId)).toEqual(before);
      expect(await movements()).toHaveLength(0);
    });

    it('releases a confirmed order’s reservation once, per line, and records who did it', async () => {
      const orderId = await placeConfirmedOrder([{ quantity: 3 }, { quantity: 2 }]);
      expect(await level(tenant.variantId)).toMatchObject({ onHand: 10, reserved: 5, version: 2 });

      const result = await cancelOrder(db, request(orderId));
      expect(result.replayed).toBe(false);
      expect(result.order.status).toBe('cancelled');
      expect(await orderState(orderId)).toMatchObject({ status: 'cancelled', version: 3 });
      expect(await level(tenant.variantId)).toMatchObject({ onHand: 10, reserved: 0, version: 3 });

      const lines = await lineIds(orderId);
      const releases = await movementsOfKind('release');
      expect(releases).toHaveLength(2);
      expect(releases.map((row) => [row.orderItemId, row.quantity]).sort()).toEqual(
        [
          [lines[0], 3],
          [lines[1], 2],
        ].sort()
      );
      for (const release of releases) {
        expect(release).toMatchObject({
          workspaceId: tenant.workspaceId,
          variantId: tenant.variantId,
          createdByMemberId: tenant.memberId,
          inspected: false,
        });
      }
      // The reservation history stays; the release is a new immutable row beside it.
      expect(await movementsOfKind('reserve')).toHaveLength(2);
      await expectLedgerMatchesReserved([tenant.variantId]);
    });

    it('releases each variant of a multi-variant order and keeps other orders’ reservations', async () => {
      const second = await addVariant(tenant, 10);
      const kept = await placeConfirmedOrder([{ quantity: 2 }]);
      const orderId = await placeConfirmedOrder([
        { quantity: 1 },
        { quantity: 4, variantId: second },
        { quantity: 2, variantId: second },
      ]);
      expect(await level(tenant.variantId)).toMatchObject({ reserved: 3 });
      expect(await level(second)).toMatchObject({ reserved: 6 });

      await cancelOrder(db, request(orderId));
      expect(await level(tenant.variantId)).toMatchObject({ onHand: 10, reserved: 2 });
      expect(await level(second)).toMatchObject({ onHand: 10, reserved: 0 });
      expect((await orderState(kept)).status).toBe('confirmed');
      expect(await movementsOfKind('release')).toHaveLength(3);
      await expectLedgerMatchesReserved([tenant.variantId, second]);
    });

    it('cancels a processing order that is still unfulfilled and releases its stock', async () => {
      const orderId = await placeConfirmedOrder([{ quantity: 4 }]);
      await forceState(orderId, { status: 'processing' });
      const result = await cancelOrder(db, request(orderId));
      expect(result.order.status).toBe('cancelled');
      expect(await level(tenant.variantId)).toMatchObject({ reserved: 0 });
      expect(await movementsOfKind('release')).toHaveLength(1);
    });

    it('lets the stock be reserved again after a cancellation', async () => {
      const first = await placeConfirmedOrder([{ quantity: 10 }]);
      const blocked = await placeOrder(tenant, [{ quantity: 10 }]);
      const stuck = {
        workspaceId: tenant.workspaceId,
        memberId: tenant.memberId,
        permissions: AGENT,
        orderId: blocked,
      };
      expect((await refusal(confirmOrder(db, stuck))).kind).toBe('validation_failed');
      await cancelOrder(db, request(first));
      await confirmOrder(db, stuck);
      expect(await level(tenant.variantId)).toMatchObject({ onHand: 10, reserved: 10 });
      await expectLedgerMatchesReserved([tenant.variantId]);
    });
  });

  describe('refused states', () => {
    const notCancellable = {
      kind: 'validation_failed',
      fields: { status: 'This order can no longer be cancelled.' },
    };

    it.each([
      ['a packed confirmed order', { status: 'confirmed', fulfilmentStatus: 'packed' }],
      ['a packed processing order', { status: 'processing', fulfilmentStatus: 'packed' }],
      ['a shipped order', { status: 'shipped', fulfilmentStatus: 'shipped' }],
      ['a delivered order', { status: 'delivered', fulfilmentStatus: 'delivered' }],
      [
        'a returned order',
        { status: 'returned', fulfilmentStatus: 'delivered', returnStatus: 'received' },
      ],
    ] as const)('refuses %s and writes nothing', async (_label, state) => {
      const orderId = await placeConfirmedOrder([{ quantity: 3 }]);
      await forceState(orderId, state);
      const before = await orderState(orderId);
      const variantBefore = await level(tenant.variantId);
      const ledgerBefore = await movements();

      expect(await refusal(cancelOrder(db, request(orderId)))).toEqual(notCancellable);
      expect(await orderState(orderId)).toEqual(before);
      expect(await level(tenant.variantId)).toEqual(variantBefore);
      expect(await movements()).toHaveLength(ledgerBefore.length);
    });

    it('never moves the fulfilment state: a packed order must be unpacked by its own step first', async () => {
      const orderId = await placeConfirmedOrder([{ quantity: 1 }]);
      await forceState(orderId, { fulfilmentStatus: 'packed' });
      await refusal(cancelOrder(db, request(orderId)));
      expect((await orderState(orderId)).fulfilmentStatus).toBe('packed');
      await forceState(orderId, { fulfilmentStatus: 'unfulfilled' });
      await cancelOrder(db, request(orderId));
      expect(await orderState(orderId)).toMatchObject({
        status: 'cancelled',
        fulfilmentStatus: 'unfulfilled',
      });
    });
  });

  describe('replay', () => {
    it('replays a cancelled order with the same answer and writes nothing', async () => {
      const orderId = await placeConfirmedOrder([{ quantity: 3 }]);
      const first = await cancelOrder(db, request(orderId));
      const second = await cancelOrder(db, request(orderId));
      expect(second.replayed).toBe(true);
      expect(second.order).toEqual(first.order);
      expect(await orderState(orderId)).toMatchObject({ status: 'cancelled', version: 3 });
      expect(await level(tenant.variantId)).toMatchObject({ reserved: 0, version: 3 });
      expect(await movementsOfKind('release')).toHaveLength(1);
    });

    it('replays a cancelled order that never held stock without a release', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 3 }]);
      await cancelOrder(db, request(orderId));
      const second = await cancelOrder(db, request(orderId));
      expect(second.replayed).toBe(true);
      expect(await movements()).toHaveLength(0);
      expect((await orderState(orderId)).version).toBe(2);
    });

    it('repeats safely after many cancellations in a row', async () => {
      const orderId = await placeConfirmedOrder([{ quantity: 2 }]);
      for (let attempt = 0; attempt < 5; attempt++) {
        await cancelOrder(db, request(orderId));
      }
      expect(await level(tenant.variantId)).toMatchObject({ reserved: 0, version: 3 });
      expect(await movementsOfKind('release')).toHaveLength(1);
    });

    it('returns the linked conversation only to a member with inbox.read, on cancel and replay', async () => {
      const withoutInbox: Permission[] = AGENT.filter((permission) => permission !== 'inbox.read');
      const orderId = await placeOrder(tenant, [{ quantity: 1 }]);
      const first = await cancelOrder(db, request(orderId, { permissions: withoutInbox }));
      const replay = await cancelOrder(db, request(orderId, { permissions: withoutInbox }));
      expect(first.order.conversationId).toBeNull();
      expect(replay.order.conversationId).toBeNull();
    });
  });

  describe('payments are left alone', () => {
    it('keeps a partly paid order’s payment status and ledger, and still accepts a refund afterwards', async () => {
      const orderId = await placeConfirmedOrder([{ quantity: 2 }]);
      await addPaymentEntry(db, tenant, orderId, 'payment', 5_000);
      expect((await orderState(orderId)).paymentStatus).toBe('partially_paid');

      const result = await cancelOrder(db, request(orderId));
      expect(result.order.paymentStatus).toBe('partially_paid');
      expect(await orderState(orderId)).toMatchObject({
        status: 'cancelled',
        paymentStatus: 'partially_paid',
      });
      const entries = await db.select().from(orderPaymentEntries);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ kind: 'payment', amountMinor: 5_000 });

      // Money received on a cancelled order is returned through the ledger, by a later step.
      await addPaymentEntry(db, tenant, orderId, 'refund', 5_000);
      expect((await orderState(orderId)).paymentStatus).toBe('refunded');
      expect((await orderState(orderId)).status).toBe('cancelled');
    });

    it('does not mark an unpaid or fully paid order refunded', async () => {
      const unpaid = await placeConfirmedOrder([{ quantity: 1 }]);
      const paid = await placeConfirmedOrder([{ quantity: 1 }]);
      const [{ total }] = (await db
        .select({ total: orders.totalMinor })
        .from(orders)
        .where(eq(orders.id, paid))) as [{ total: number }];
      await addPaymentEntry(db, tenant, paid, 'payment', total);

      await cancelOrder(db, request(unpaid));
      await cancelOrder(db, request(paid));
      expect((await orderState(unpaid)).paymentStatus).toBe('unpaid');
      expect((await orderState(paid)).paymentStatus).toBe('paid');
      expect(await db.select().from(orderPaymentEntries)).toHaveLength(1);
    });
  });

  describe('data faults fail closed', () => {
    /** Asserts nothing was written for the order and no transaction leaked. */
    async function expectUntouched(orderId: string, status: string, ledgerRows: number) {
      expect((await orderState(orderId)).status).toBe(status);
      expect(await movements()).toHaveLength(ledgerRows);
      await expectNoLeakedTransactions();
    }

    it('refuses a confirmed order that lacks its reservation rows', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 3 }]);
      await forceState(orderId, { status: 'confirmed' });
      await expect(cancelOrder(db, request(orderId))).rejects.toThrow('order_ledger_inconsistent');
      await expectUntouched(orderId, 'confirmed', 0);
    });

    it('refuses an order where only some lines hold a reservation', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 1 }, { quantity: 2 }]);
      await forceState(orderId, { status: 'confirmed' });
      const [line] = await lineIds(orderId);
      await db.insert(stockMovements).values({
        workspaceId: tenant.workspaceId,
        variantId: tenant.variantId,
        orderItemId: line!,
        kind: 'reserve',
        quantity: 1,
      });
      await db
        .update(productVariants)
        .set({ reserved: 1 })
        .where(eq(productVariants.id, tenant.variantId));
      await expect(cancelOrder(db, request(orderId))).rejects.toThrow('order_ledger_inconsistent');
      await expectUntouched(orderId, 'confirmed', 1);
      expect(await level(tenant.variantId)).toMatchObject({ reserved: 1 });
    });

    it('refuses a new order that already holds a reservation', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 1 }]);
      const [line] = await lineIds(orderId);
      await db.insert(stockMovements).values({
        workspaceId: tenant.workspaceId,
        variantId: tenant.variantId,
        orderItemId: line!,
        kind: 'reserve',
        quantity: 1,
      });
      await expect(cancelOrder(db, request(orderId))).rejects.toThrow('order_ledger_inconsistent');
      await expectUntouched(orderId, 'new', 1);
    });

    it('refuses an order whose reservation was already released or deducted', async () => {
      const released = await placeConfirmedOrder([{ quantity: 1 }]);
      const [releasedLine] = await lineIds(released);
      await db.insert(stockMovements).values({
        workspaceId: tenant.workspaceId,
        variantId: tenant.variantId,
        orderItemId: releasedLine!,
        kind: 'release',
        quantity: 1,
      });
      await expect(cancelOrder(db, request(released))).rejects.toThrow('order_ledger_inconsistent');

      const deducted = await placeConfirmedOrder([{ quantity: 1 }]);
      const [deductedLine] = await lineIds(deducted);
      await db.insert(stockMovements).values({
        workspaceId: tenant.workspaceId,
        variantId: tenant.variantId,
        orderItemId: deductedLine!,
        kind: 'deduct',
        quantity: 1,
      });
      await expect(cancelOrder(db, request(deducted))).rejects.toThrow('order_ledger_inconsistent');
      expect((await orderState(released)).status).toBe('confirmed');
      expect((await orderState(deducted)).status).toBe('confirmed');
      await expectNoLeakedTransactions();
    });

    it('cannot record a reservation against another variant than the line (database refuses it)', async () => {
      const second = await addVariant(tenant, 10);
      const orderId = await placeOrder(tenant, [{ quantity: 1 }]);
      await forceState(orderId, { status: 'confirmed' });
      const [line] = await lineIds(orderId);
      await expect(
        db.insert(stockMovements).values({
          workspaceId: tenant.workspaceId,
          variantId: second,
          orderItemId: line!,
          kind: 'reserve',
          quantity: 1,
        })
      ).rejects.toThrow();
      await expect(cancelOrder(db, request(orderId))).rejects.toThrow('order_ledger_inconsistent');
      await expectUntouched(orderId, 'confirmed', 0);
    });

    it('refuses a reservation whose quantity differs from the line and writes nothing', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 3 }]);
      await forceState(orderId, { status: 'confirmed' });
      const [line] = await lineIds(orderId);
      await db.insert(stockMovements).values({
        workspaceId: tenant.workspaceId,
        variantId: tenant.variantId,
        orderItemId: line!,
        kind: 'reserve',
        quantity: 2,
      });
      await db
        .update(productVariants)
        .set({ reserved: 2 })
        .where(eq(productVariants.id, tenant.variantId));
      await expect(cancelOrder(db, request(orderId))).rejects.toThrow('order_ledger_inconsistent');
      await expectUntouched(orderId, 'confirmed', 1);
      expect(await level(tenant.variantId)).toMatchObject({ reserved: 2 });
    });

    it('refuses to replay a cancelled order that still holds its reservation, or whose release differs', async () => {
      const held = await placeConfirmedOrder([{ quantity: 2 }]);
      // Cancelled by hand without the release: the reservation is still open.
      await forceState(held, { status: 'cancelled' });
      await expect(cancelOrder(db, request(held))).rejects.toThrow('order_ledger_inconsistent');

      const mismatched = await placeConfirmedOrder([{ quantity: 3 }]);
      const [line] = await lineIds(mismatched);
      await db.insert(stockMovements).values({
        workspaceId: tenant.workspaceId,
        variantId: tenant.variantId,
        orderItemId: line!,
        kind: 'release',
        quantity: 2,
      });
      await forceState(mismatched, { status: 'cancelled' });
      await expect(cancelOrder(db, request(mismatched))).rejects.toThrow(
        'order_ledger_inconsistent'
      );
      await expectNoLeakedTransactions();
    });

    it('refuses when the variant’s reserved count cannot cover the recorded reservation, and rolls everything back', async () => {
      const second = await addVariant(tenant, 10);
      const orderId = await placeConfirmedOrder([
        { quantity: 2 },
        { quantity: 3, variantId: second },
      ]);
      // The second variant's counter was corrupted; the first is healthy and must not be released alone.
      await db.update(productVariants).set({ reserved: 1 }).where(eq(productVariants.id, second));
      const first = await level(tenant.variantId);

      await expect(cancelOrder(db, request(orderId))).rejects.toThrow('order_stock_corrupt');
      expect((await orderState(orderId)).status).toBe('confirmed');
      expect(await level(tenant.variantId)).toEqual(first);
      expect(await level(second)).toMatchObject({ reserved: 1 });
      expect(await movementsOfKind('release')).toHaveLength(0);
      await expectNoLeakedTransactions();
    });
  });

  describe('access and tenancy', () => {
    it('refuses a member without orders.create before touching the order', async () => {
      const orderId = await placeConfirmedOrder([{ quantity: 1 }]);
      const readOnly: Permission[] = ['orders.read', 'inbox.read'];
      expect(await refusal(cancelOrder(db, request(orderId, { permissions: readOnly })))).toEqual({
        kind: 'forbidden',
        fields: undefined,
      });
      expect((await orderState(orderId)).status).toBe('confirmed');
      expect(await movementsOfKind('release')).toHaveLength(0);
    });

    it('treats another workspace’s order exactly like a missing one and changes nothing', async () => {
      const foreignOrder = await placeConfirmedOrder([{ quantity: 2 }], other);
      const ownOrder = await placeConfirmedOrder([{ quantity: 1 }]);
      const crossTenant = await refusal(cancelOrder(db, request(foreignOrder)));
      const missing = await refusal(cancelOrder(db, request(randomUUID())));
      expect(crossTenant).toEqual({ kind: 'not_found', fields: undefined });
      expect(crossTenant).toEqual(missing);

      expect((await orderState(foreignOrder)).status).toBe('confirmed');
      expect(await level(other.variantId)).toMatchObject({ reserved: 2 });
      expect((await orderState(ownOrder)).status).toBe('confirmed');
      expect(await level(tenant.variantId)).toMatchObject({ reserved: 1 });
      expect(await movementsOfKind('release')).toHaveLength(0);
      await expectNoLeakedTransactions();
    });

    it('refuses a member of another workspace as the actor and rolls everything back', async () => {
      const orderId = await placeConfirmedOrder([{ quantity: 2 }]);
      expect(
        await refusal(cancelOrder(db, request(orderId, { memberId: other.memberId })))
      ).toEqual({ kind: 'forbidden', fields: undefined });
      expect((await orderState(orderId)).status).toBe('confirmed');
      expect(await movementsOfKind('release')).toHaveLength(0);
      expect(await level(tenant.variantId)).toMatchObject({ reserved: 2 });
      await expectNoLeakedTransactions();
    });

    it('lets each workspace cancel its own orders independently', async () => {
      const mine = await placeConfirmedOrder([{ quantity: 2 }]);
      const theirs = await placeConfirmedOrder([{ quantity: 4 }], other);
      await cancelOrder(db, request(mine));
      expect(await level(tenant.variantId)).toMatchObject({ reserved: 0 });
      expect(await level(other.variantId)).toMatchObject({ reserved: 4 });
      await cancelOrder(db, request(theirs, {}, other));
      expect(await level(other.variantId)).toMatchObject({ reserved: 0 });
      const releases = await movementsOfKind('release');
      expect(new Set(releases.map((row) => row.workspaceId))).toEqual(
        new Set([tenant.workspaceId, other.workspaceId])
      );
    });
  });

  describe('archived catalog at cancellation', () => {
    it('releases exactly the reserved quantity of a variant archived after confirmation', async () => {
      const extra = await addVariant(tenant, 10);
      const orderId = await placeConfirmedOrder([
        { quantity: 3 },
        { quantity: 2, variantId: extra },
      ]);
      await db
        .update(productVariants)
        .set({ status: 'archived' })
        .where(eq(productVariants.id, extra));
      const result = await cancelOrder(db, request(orderId));
      expect(result.replayed).toBe(false);
      expect(await level(extra)).toMatchObject({ onHand: 10, reserved: 0 });
      expect(await level(tenant.variantId)).toMatchObject({ onHand: 10, reserved: 0 });
      const releases = await movementsOfKind('release');
      expect(releases.map((row) => row.quantity).sort()).toEqual([2, 3]);
      expect((await cancelOrder(db, request(orderId))).replayed).toBe(true);
      expect(await movementsOfKind('release')).toHaveLength(2);
      await expectLedgerMatchesReserved([tenant.variantId, extra]);
    });

    it('releases the stock of a product archived after confirmation, once, even on replay', async () => {
      const orderId = await placeConfirmedOrder([{ quantity: 4 }]);
      await db
        .update(products)
        .set({ status: 'archived' })
        .where(eq(products.id, tenant.productId));
      await cancelOrder(db, request(orderId));
      await cancelOrder(db, request(orderId));
      expect(await level(tenant.variantId)).toMatchObject({ onHand: 10, reserved: 0 });
      expect(await movementsOfKind('release')).toHaveLength(1);
      expect((await orderState(orderId)).status).toBe('cancelled');
    });

    it('waits for an in-flight product archive and then still releases the reservation', async () => {
      const orderId = await placeConfirmedOrder([{ quantity: 2 }]);
      const archive = holdTransaction(async (tx) => {
        await tx
          .update(products)
          .set({ status: 'archived' })
          .where(eq(products.id, tenant.productId));
      });
      try {
        await archive.ready;
        const pending = cancelOrder(db, request(orderId));
        await waitForBlockedSessions(1);
        archive.release();
        await archive.finished;
        expect((await pending).replayed).toBe(false);
      } finally {
        archive.release();
        await archive.finished.catch(() => undefined);
      }
      expect(await level(tenant.variantId)).toMatchObject({ reserved: 0 });
      expect(await movementsOfKind('release')).toHaveLength(1);
      await expectLedgerMatchesReserved([tenant.variantId]);
    });
  });

  describe('actor revalidation inside the transaction', () => {
    /** Marks a member as removed, as a removal landing after the request was authorised would. */
    function removeMember(memberId: string) {
      return db
        .update(workspaceMembers)
        .set({ removedAt: new Date() })
        .where(eq(workspaceMembers.id, memberId));
    }

    /** Asserts a refused actor changed nothing: the order keeps its status, the reservation stays, no release row exists. */
    async function expectNothingChanged(orderId: string, status: 'new' | 'confirmed') {
      expect((await orderState(orderId)).status).toBe(status);
      expect(await level(tenant.variantId)).toMatchObject({ reserved: status === 'new' ? 0 : 2 });
      expect(await movementsOfKind('release')).toHaveLength(0);
      expect(await movements()).toHaveLength(status === 'new' ? 0 : 1);
    }

    it('refuses a member removed after the request was authorised, and changes nothing', async () => {
      const orderId = await placeConfirmedOrder([{ quantity: 2 }]);
      const before = await level(tenant.variantId);
      await removeMember(tenant.memberId);
      expect((await refusal(cancelOrder(db, request(orderId)))).kind).toBe('forbidden');
      await expectNothingChanged(orderId, 'confirmed');
      expect(await level(tenant.variantId)).toEqual(before);
    });

    it('refuses a replay by a removed member, before reading the order', async () => {
      const orderId = await placeConfirmedOrder([{ quantity: 2 }]);
      await cancelOrder(db, request(orderId));
      await removeMember(tenant.memberId);
      expect((await refusal(cancelOrder(db, request(orderId)))).kind).toBe('forbidden');
      expect((await orderState(orderId)).status).toBe('cancelled');
      expect(await movementsOfKind('release')).toHaveLength(1);
    });

    it('answers a removed member with forbidden even for an order that does not exist', async () => {
      await removeMember(tenant.memberId);
      expect((await refusal(cancelOrder(db, request(randomUUID())))).kind).toBe('forbidden');
    });

    it('refuses an actor id that belongs to another workspace, and one paired with another workspace id', async () => {
      const orderId = await placeConfirmedOrder([{ quantity: 2 }]);
      expect(
        (await refusal(cancelOrder(db, request(orderId, { memberId: other.memberId })))).kind
      ).toBe('forbidden');
      expect(
        (await refusal(cancelOrder(db, request(orderId, { workspaceId: other.workspaceId })))).kind
      ).toBe('forbidden');
      await expectNothingChanged(orderId, 'confirmed');
    });

    it('refuses malformed actor ids without a database error', async () => {
      const orderId = await placeConfirmedOrder([{ quantity: 2 }]);
      expect(
        (await refusal(cancelOrder(db, request(orderId, { memberId: 'not-a-uuid' })))).kind
      ).toBe('forbidden');
      expect(
        (await refusal(cancelOrder(db, request(orderId, { workspaceId: 'not-a-uuid' })))).kind
      ).toBe('forbidden');
      await expectNothingChanged(orderId, 'confirmed');
    });

    it('refuses when the workspace is no longer active', async () => {
      const orderId = await placeConfirmedOrder([{ quantity: 2 }]);
      await db
        .update(workspaces)
        .set({ status: 'deleting' })
        .where(eq(workspaces.id, tenant.workspaceId));
      expect((await refusal(cancelOrder(db, request(orderId)))).kind).toBe('forbidden');
      await expectNothingChanged(orderId, 'confirmed');
    });

    it('still treats another workspace’s order as not-found for a valid member', async () => {
      const foreignOrderId = await placeConfirmedOrder([{ quantity: 1 }], other);
      expect((await refusal(cancelOrder(db, request(foreignOrderId)))).kind).toBe('not_found');
      expect((await level(other.variantId)).reserved).toBe(1);
    });

    it('lets an authorised member replay after a different member is removed', async () => {
      const orderId = await placeConfirmedOrder([{ quantity: 2 }]);
      await cancelOrder(db, request(orderId));
      await removeMember(other.memberId);
      expect((await cancelOrder(db, request(orderId))).replayed).toBe(true);
      expect(await movementsOfKind('release')).toHaveLength(1);
    });

    it('waits for an in-flight member removal and then refuses, changing nothing', async () => {
      const orderId = await placeConfirmedOrder([{ quantity: 2 }]);
      const removal = holdTransaction(async (tx) => {
        await tx
          .update(workspaceMembers)
          .set({ removedAt: new Date() })
          .where(eq(workspaceMembers.id, tenant.memberId));
      });
      try {
        await removal.ready;
        const pending = refusal(cancelOrder(db, request(orderId)));
        await waitForBlockedSessions(1);
        removal.release();
        await removal.finished;
        expect((await pending).kind).toBe('forbidden');
      } finally {
        removal.release();
        await removal.finished.catch(() => undefined);
      }
      await expectNothingChanged(orderId, 'confirmed');
    });

    it('holds a concurrent member removal back until the cancellation commits', async () => {
      const orderId = await placeConfirmedOrder([{ quantity: 2 }]);
      const holder = holdTransaction(async (tx) => {
        await tx
          .select({ id: productVariants.id })
          .from(productVariants)
          .where(eq(productVariants.id, tenant.variantId))
          .for('update');
      });
      let removalDone = false;
      let cancelling: ReturnType<typeof cancelOrder> | undefined;
      let removing: Promise<void> | undefined;
      try {
        await holder.ready;
        cancelling = cancelOrder(db, request(orderId));
        await waitForBlockedSessions(1);
        removing = removeMember(tenant.memberId).then(() => {
          removalDone = true;
        });
        await waitForBlockedSessions(2);
        expect(removalDone).toBe(false);
      } finally {
        holder.release();
        await holder.finished.catch(() => undefined);
      }
      expect((await cancelling!).replayed).toBe(false);
      await removing!;
      expect((await orderState(orderId)).status).toBe('cancelled');
      expect(await movementsOfKind('release')).toHaveLength(1);
      expect((await refusal(cancelOrder(db, request(orderId)))).kind).toBe('forbidden');
    });
  });

  describe('concurrency', () => {
    it('releases once when the same order is cancelled by many requests at once', async () => {
      const orderId = await placeConfirmedOrder([{ quantity: 3 }, { quantity: 2 }]);
      const results = await Promise.all(
        Array.from({ length: 10 }, () => cancelOrder(db, request(orderId)))
      );
      expect(results.filter((result) => !result.replayed)).toHaveLength(1);
      expect(results.filter((result) => result.replayed)).toHaveLength(9);
      expect(await level(tenant.variantId)).toMatchObject({ reserved: 0, version: 3 });
      expect(await movementsOfKind('release')).toHaveLength(2);
      expect(await orderState(orderId)).toMatchObject({ status: 'cancelled', version: 3 });
      await expectLedgerMatchesReserved([tenant.variantId]);
    });

    it('keeps the ledger whole when confirm and cancel race on the same new order', async () => {
      const orderIds = await Promise.all(
        Array.from({ length: 10 }, () => placeOrder(tenant, [{ quantity: 1 }]))
      );
      const outcomes = await Promise.allSettled(
        orderIds.flatMap((orderId) => [
          confirmOrder(db, {
            workspaceId: tenant.workspaceId,
            memberId: tenant.memberId,
            permissions: AGENT,
            orderId,
          }),
          cancelOrder(db, request(orderId)),
        ])
      );
      // Cancel always succeeds; confirm either ran first (then was released) or found the order cancelled.
      outcomes.forEach((outcome, index) => {
        if (index % 2 === 1) {
          expect(outcome.status).toBe('fulfilled');
        } else if (outcome.status === 'rejected') {
          expect(outcome.reason).toMatchObject({ kind: 'validation_failed' });
        }
      });
      for (const orderId of orderIds) {
        expect((await orderState(orderId)).status).toBe('cancelled');
        const rows = await db
          .select({ kind: stockMovements.kind })
          .from(stockMovements)
          .innerJoin(orderItems, eq(orderItems.id, stockMovements.orderItemId))
          .where(and(eq(orderItems.orderId, orderId)));
        const kinds = rows.map((row) => row.kind).sort();
        expect([[], ['release', 'reserve']]).toContainEqual(kinds);
      }
      expect(await level(tenant.variantId)).toMatchObject({ reserved: 0 });
      await expectLedgerMatchesReserved([tenant.variantId]);
      await expectNoLeakedTransactions();
    });

    it('frees scarce stock for a waiting order without ever overselling', async () => {
      const holder = await placeConfirmedOrder([{ quantity: 10 }]);
      const waiting = await placeOrder(tenant, [{ quantity: 10 }]);
      const [cancelled, confirmed] = await Promise.allSettled([
        cancelOrder(db, request(holder)),
        confirmOrder(db, {
          workspaceId: tenant.workspaceId,
          memberId: tenant.memberId,
          permissions: AGENT,
          orderId: waiting,
        }),
      ]);
      expect(cancelled.status).toBe('fulfilled');
      const stock = await level(tenant.variantId);
      expect(stock.reserved).toBeLessThanOrEqual(stock.onHand);
      if (confirmed.status === 'fulfilled') {
        expect(stock.reserved).toBe(10);
        expect((await orderState(waiting)).status).toBe('confirmed');
      } else {
        expect(confirmed.reason).toMatchObject({ kind: 'validation_failed' });
        expect(stock.reserved).toBe(0);
      }
      await expectLedgerMatchesReserved([tenant.variantId]);
    });

    it('does not deadlock when orders list the same variants in opposite orders', async () => {
      const first = tenant.variantId;
      const second = await addVariant(tenant, 100);
      await db.update(productVariants).set({ onHand: 100 }).where(eq(productVariants.id, first));
      const orderIds: string[] = [];
      for (let index = 0; index < 8; index++) {
        orderIds.push(
          await placeConfirmedOrder(
            index % 2 === 0
              ? [
                  { quantity: 1, variantId: first },
                  { quantity: 1, variantId: second },
                ]
              : [
                  { quantity: 1, variantId: second },
                  { quantity: 1, variantId: first },
                ]
          )
        );
      }
      await Promise.all(orderIds.map((orderId) => cancelOrder(db, request(orderId))));
      expect(await level(first)).toMatchObject({ reserved: 0 });
      expect(await level(second)).toMatchObject({ reserved: 0 });
      expect(await movementsOfKind('release')).toHaveLength(16);
      await expectLedgerMatchesReserved([first, second]);
    });
  });

  describe('ledger and schema guards', () => {
    it('keeps release rows immutable', async () => {
      const orderId = await placeConfirmedOrder([{ quantity: 1 }]);
      await cancelOrder(db, request(orderId));
      await expect(db.update(stockMovements).set({ quantity: 2 })).rejects.toThrow();
      await expect(db.delete(stockMovements)).rejects.toThrow();
    });

    it('cannot release a line twice even if the service guard were bypassed', async () => {
      const orderId = await placeConfirmedOrder([{ quantity: 1 }]);
      await cancelOrder(db, request(orderId));
      const [row] = await movementsOfKind('release');
      await expect(
        db.insert(stockMovements).values({
          workspaceId: tenant.workspaceId,
          variantId: tenant.variantId,
          orderItemId: row!.orderItemId,
          kind: 'release',
          quantity: 1,
        })
      ).rejects.toThrow();
    });

    it('keeps a cancelled order cancelled', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 1 }]);
      await cancelOrder(db, request(orderId));
      await expect(forceState(orderId, { status: 'confirmed' })).rejects.toThrow();
    });
  });

  describe('POST /api/workspaces/:workspaceId/orders/:orderId/cancel', () => {
    /** Mounts the route over the real service for a member of the given tenant, or nobody. */
    function appFor(member: OrderTenant | null, writesEnabled = true) {
      return new Hono().route(
        '/',
        createOrderRoutes({
          ...UNUSED_FULFILMENT_STEPS,
          // The signed-in account is the one the member row belongs to, as the route now binds it.
          getSessionUser: async () => ({
            id: member?.userId ?? randomUUID(),
            name: 'Seller',
            role: 'user',
          }),
          findMembership: async (workspaceId) =>
            member && workspaceId === member.workspaceId
              ? { memberId: member.memberId, role: WorkspaceRole.AGENT }
              : null,
          createOrder: async () => {
            throw new Error('Not used.');
          },
          createEnabled: writesEnabled,
          manualCreateEnabled: writesEnabled,
          listOrders: (listed) => listOrders(db, listed),
          readOrder: (read) => getOrder(db, read),
          confirmOrder: (confirmed) => confirmOrder(db, confirmed),
          cancelOrder: (cancelled) => cancelOrder(db, cancelled),
        })
      );
    }
    const path = (owner: OrderTenant, orderId: string) =>
      `/api/workspaces/${owner.workspaceId}/orders/${orderId}/cancel`;

    it('cancels over HTTP, replays with the same answer, and exposes no internal fields', async () => {
      const orderId = await placeConfirmedOrder([{ quantity: 2 }]);
      const app = appFor(tenant);
      const first = await app.request(path(tenant, orderId), { method: 'POST' });
      const second = await app.request(path(tenant, orderId), { method: 'POST' });
      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      const body = await first.json();
      expect(body).toEqual(await second.json());
      expect(body.order.status).toBe('cancelled');
      for (const secret of ['idempotencyKey', 'requestHash', 'workspaceId', 'internalNote']) {
        expect(body.order).not.toHaveProperty(secret);
      }
      expect(await movementsOfKind('release')).toHaveLength(1);
      expect(await level(tenant.variantId)).toMatchObject({ reserved: 0 });
    });

    it('gives a cross-workspace order, a missing order and a malformed id one identical 404', async () => {
      const foreignOrder = await placeConfirmedOrder([{ quantity: 1 }], other);
      const app = appFor(tenant);
      const crossTenant = await app.request(path(tenant, foreignOrder), { method: 'POST' });
      const missing = await app.request(path(tenant, randomUUID()), { method: 'POST' });
      const malformed = await app.request(path(tenant, 'not-a-uuid'), { method: 'POST' });
      expect(crossTenant.status).toBe(404);
      const body = await crossTenant.json();
      expect(await missing.json()).toEqual(body);
      expect(await malformed.json()).toEqual(body);
      expect((await orderState(foreignOrder)).status).toBe('confirmed');
      expect(await movementsOfKind('release')).toHaveLength(0);
    });

    it('answers 404 to a non-member of the workspace and changes nothing', async () => {
      const orderId = await placeConfirmedOrder([{ quantity: 1 }]);
      const response = await appFor(other).request(path(tenant, orderId), { method: 'POST' });
      expect(response.status).toBe(404);
      expect((await orderState(orderId)).status).toBe('confirmed');
    });

    it('answers 503 and writes nothing while the global order-write gate is off', async () => {
      const orderId = await placeConfirmedOrder([{ quantity: 2 }]);
      const before = await level(tenant.variantId);
      const response = await appFor(tenant, false).request(path(tenant, orderId), {
        method: 'POST',
      });
      expect(response.status).toBe(503);
      expect((await response.json()).error.code).toBe('service_unavailable');
      expect((await orderState(orderId)).status).toBe('confirmed');
      expect(await level(tenant.variantId)).toEqual(before);
      expect(await movementsOfKind('release')).toHaveLength(0);
    });

    it('keeps the gate closed for a replay of an already cancelled order', async () => {
      const orderId = await placeConfirmedOrder([{ quantity: 1 }]);
      await cancelOrder(db, request(orderId));
      const response = await appFor(tenant, false).request(path(tenant, orderId), {
        method: 'POST',
      });
      expect(response.status).toBe(503);
      expect(await movementsOfKind('release')).toHaveLength(1);
    });

    it('answers 403 and changes nothing for a member removed after the route authorised them', async () => {
      const orderId = await placeConfirmedOrder([{ quantity: 2 }]);
      const app = appFor(tenant);
      await db
        .update(workspaceMembers)
        .set({ removedAt: new Date() })
        .where(eq(workspaceMembers.id, tenant.memberId));
      const response = await app.request(path(tenant, orderId), { method: 'POST' });
      expect(response.status).toBe(403);
      expect((await orderState(orderId)).status).toBe('confirmed');
      expect(await level(tenant.variantId)).toMatchObject({ reserved: 2 });
      expect(await movementsOfKind('release')).toHaveLength(0);
    });

    it('answers 422 on the status field for an order that has shipped', async () => {
      const orderId = await placeConfirmedOrder([{ quantity: 1 }]);
      await forceState(orderId, { status: 'shipped', fulfilmentStatus: 'shipped' });
      const response = await appFor(tenant).request(path(tenant, orderId), { method: 'POST' });
      expect(response.status).toBe(422);
      expect((await response.json()).error.fields).toEqual({
        status: 'This order can no longer be cancelled.',
      });
      expect(await movementsOfKind('release')).toHaveLength(0);
    });
  });
});
