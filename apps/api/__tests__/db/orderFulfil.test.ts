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
  type Database,
} from '@repo/database';
import { eq, sql } from 'drizzle-orm';

import { cancelOrder } from '../../src/modules/orders/cancelOrder';
import { confirmOrder } from '../../src/modules/orders/confirmOrder';
import { OrderRequestError } from '../../src/modules/orders/errors';
import {
  deliverOrder,
  packOrder,
  processOrder,
  shipOrder,
} from '../../src/modules/orders/fulfilOrder';
import type { ShipOrderRequest } from '../../src/modules/orders/types';
import { addPaymentEntry, buildOrder, orderTenant, type OrderTenant } from '../utils/orderFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

const AGENT = permissionsForRole(WorkspaceRole.AGENT);
const NOT_PROCESSABLE = {
  kind: 'validation_failed',
  fields: { status: 'This order is not ready to be processed.' },
};
const NOT_PACKABLE = {
  kind: 'validation_failed',
  fields: { status: 'This order is not ready to be packed.' },
};
const NOT_SHIPPABLE = {
  kind: 'validation_failed',
  fields: { status: 'This order is not ready to be shipped.' },
};
const NOT_DELIVERABLE = {
  kind: 'validation_failed',
  fields: { status: 'This order is not ready to be marked delivered.' },
};

type LineSpec = { quantity: number; variantId?: string };
type Kind = 'reserve' | 'release' | 'deduct' | 'restock';

describe('order shipping, stock deduction and delivery (real Postgres)', () => {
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

  /** Forces an order into a stored state the services cannot yet produce (processing and packed come from later slices). */
  async function forceState(
    orderId: string,
    state: Partial<Pick<typeof orders.$inferInsert, 'status' | 'fulfilmentStatus' | 'returnStatus'>>
  ) {
    await db.update(orders).set(state).where(eq(orders.id, orderId));
  }

  /** The stored version of an order, or 1 when it does not exist, as a caller that just read it would send. */
  async function versionOf(orderId: string): Promise<number> {
    const [row] = await db
      .select({ version: orders.version })
      .from(orders)
      .where(eq(orders.id, orderId));
    return row?.version ?? 1;
  }

  /** Packs with the order's current version unless the caller passes the version it saw earlier. */
  async function pack(packRequest: ShipOrderRequest, seenVersion?: number) {
    return packOrder(db, {
      ...packRequest,
      expectedVersion: seenVersion ?? (await versionOf(packRequest.orderId)),
    });
  }

  /** Retries a pack as a caller would that sent it at the version just before the order's current one. */
  async function packReplay(packRequest: ShipOrderRequest) {
    return pack(packRequest, (await versionOf(packRequest.orderId)) - 1);
  }

  /** Places an order, reserves its stock through the real confirm service, moves it through the real process and pack services, so it is ready to ship. */
  async function placeShippableOrder(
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
    await processOrder(db, request(orderId, {}, owner));
    await pack(request(orderId, {}, owner));
    return orderId;
  }

  /** A ship (or deliver) request as the route would build it for the tenant's member. */
  function request(
    orderId: string,
    overrides: Partial<ShipOrderRequest> = {},
    owner: OrderTenant = tenant
  ): ShipOrderRequest {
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
  async function movementsOfKind(kind: Kind) {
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

  /** The error a refused request threw, as its kind and fields. */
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

  /** Asserts the ledger explains the variant: reserved = reserve − release − deduct, and on-hand fell by exactly what was deducted from `initialOnHand`. */
  async function expectLedgerMatches(variantId: string, initialOnHand: number) {
    const [sums] = await db
      .select({
        reserved: sql<number>`coalesce(sum(${stockMovements.quantity}) filter (where ${stockMovements.kind} = 'reserve'), 0)::int`,
        released: sql<number>`coalesce(sum(${stockMovements.quantity}) filter (where ${stockMovements.kind} = 'release'), 0)::int`,
        deducted: sql<number>`coalesce(sum(${stockMovements.quantity}) filter (where ${stockMovements.kind} = 'deduct'), 0)::int`,
      })
      .from(stockMovements)
      .where(eq(stockMovements.variantId, variantId));
    const row = await level(variantId);
    expect(row.reserved).toBe(sums!.reserved - sums!.released - sums!.deducted);
    expect(row.onHand).toBe(initialOnHand - sums!.deducted);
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

  describe('processing', () => {
    /** Places and confirms an order, leaving it confirmed so it can be moved to processing. */
    async function placeConfirmedOrder(lines: LineSpec[], owner: OrderTenant = tenant) {
      const orderId = await placeOrder(owner, lines);
      await confirmOrder(db, {
        workspaceId: owner.workspaceId,
        memberId: owner.memberId,
        permissions: AGENT,
        orderId,
      });
      return orderId;
    }

    it('moves a confirmed order to processing without any stock or fulfilment change', async () => {
      const orderId = await placeConfirmedOrder([{ quantity: 3 }]);
      const variantBefore = await level(tenant.variantId);
      const ledgerBefore = await movements();

      const result = await processOrder(db, request(orderId));
      expect(result.replayed).toBe(false);
      expect(result.order).toMatchObject({ status: 'processing', fulfilmentStatus: 'unfulfilled' });
      expect(await orderState(orderId)).toMatchObject({
        status: 'processing',
        fulfilmentStatus: 'unfulfilled',
        version: 3,
      });
      expect(await level(tenant.variantId)).toEqual(variantBefore);
      expect(await movements()).toHaveLength(ledgerBefore.length);
    });

    it('replays a processing order and serialises concurrent attempts', async () => {
      const orderId = await placeConfirmedOrder([{ quantity: 2 }]);
      const results = await Promise.all([
        processOrder(db, request(orderId)),
        processOrder(db, request(orderId)),
      ]);
      expect(results.filter((result) => !result.replayed)).toHaveLength(1);
      const again = await processOrder(db, request(orderId));
      expect(again.replayed).toBe(true);
      expect((await orderState(orderId)).version).toBe(3);
    });

    it('lets a processing order still be cancelled while unfulfilled, releasing its stock', async () => {
      const orderId = await placeConfirmedOrder([{ quantity: 2 }]);
      await processOrder(db, request(orderId));
      await cancelOrder(db, request(orderId));
      expect(await level(tenant.variantId)).toMatchObject({ onHand: 10, reserved: 0 });
      expect((await orderState(orderId)).status).toBe('cancelled');
    });

    it.each([
      ['a new order', { status: 'new', fulfilmentStatus: 'unfulfilled' }],
      ['a shipped order', { status: 'shipped', fulfilmentStatus: 'shipped' }],
      ['a delivered order', { status: 'delivered', fulfilmentStatus: 'delivered' }],
      ['a cancelled order', { status: 'cancelled', fulfilmentStatus: 'unfulfilled' }],
    ] as const)('refuses %s and writes nothing', async (_label, state) => {
      const orderId = await placeConfirmedOrder([{ quantity: 2 }]);
      await forceState(orderId, state);
      const before = await orderState(orderId);
      expect(await refusal(processOrder(db, request(orderId)))).toEqual(NOT_PROCESSABLE);
      expect(await orderState(orderId)).toEqual(before);
    });

    it('fails closed on a confirmed order without its reservation, and on a replay that lost it', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 2 }]);
      await forceState(orderId, { status: 'confirmed' });
      await expect(processOrder(db, request(orderId))).rejects.toThrow('order_ledger_inconsistent');
      await forceState(orderId, { status: 'processing' });
      await expect(processOrder(db, request(orderId))).rejects.toThrow('order_ledger_inconsistent');
      expect(await movements()).toHaveLength(0);
      await expectNoLeakedTransactions();
    });

    it('refuses a removed actor, a member without orders.create and another workspace’s order', async () => {
      const orderId = await placeConfirmedOrder([{ quantity: 1 }]);
      const foreign = await placeConfirmedOrder([{ quantity: 1 }], other);
      expect(
        (await refusal(processOrder(db, request(orderId, { permissions: ['orders.read'] })))).kind
      ).toBe('forbidden');
      expect((await refusal(processOrder(db, request(foreign)))).kind).toBe('not_found');
      expect(
        (await refusal(processOrder(db, request(orderId, { memberId: other.memberId })))).kind
      ).toBe('forbidden');
      await db
        .update(workspaceMembers)
        .set({ removedAt: new Date() })
        .where(eq(workspaceMembers.id, tenant.memberId));
      expect((await refusal(processOrder(db, request(orderId)))).kind).toBe('forbidden');
      expect((await orderState(orderId)).status).toBe('confirmed');
      expect((await orderState(foreign)).status).toBe('confirmed');
    });
  });

  describe('packing', () => {
    /** Places an order and moves it to processing through the real services, leaving it unpacked. */
    async function placeProcessingOrder(lines: LineSpec[], owner: OrderTenant = tenant) {
      const orderId = await placeOrder(owner, lines);
      await confirmOrder(db, {
        workspaceId: owner.workspaceId,
        memberId: owner.memberId,
        permissions: AGENT,
        orderId,
      });
      await processOrder(db, request(orderId, {}, owner));
      return orderId;
    }

    it('packs a processing order: fulfilment moves, status stays, no stock or ledger change', async () => {
      const second = await addVariant(tenant, 10);
      const orderId = await placeProcessingOrder([
        { quantity: 3 },
        { quantity: 2, variantId: second },
      ]);
      const first = await level(tenant.variantId);
      const secondBefore = await level(second);
      const ledgerBefore = await movements();

      const result = await pack(request(orderId));
      expect(result.replayed).toBe(false);
      expect(result.order).toMatchObject({ status: 'processing', fulfilmentStatus: 'packed' });
      expect(await orderState(orderId)).toMatchObject({
        status: 'processing',
        fulfilmentStatus: 'packed',
        returnStatus: 'none',
        version: 4,
      });
      expect(await level(tenant.variantId)).toEqual(first);
      expect(await level(second)).toEqual(secondBefore);
      expect(await movements()).toEqual(ledgerBefore);
      expect(await movementsOfKind('deduct')).toHaveLength(0);
    });

    it('replays a packed order and serialises concurrent packs so exactly one moves it', async () => {
      const orderId = await placeProcessingOrder([{ quantity: 2 }]);
      const seen = await versionOf(orderId);
      const results = await Promise.all([
        pack(request(orderId), seen),
        pack(request(orderId), seen),
        pack(request(orderId), seen),
      ]);
      expect(results.filter((result) => !result.replayed)).toHaveLength(1);
      const again = await pack(request(orderId), seen);
      expect(again.replayed).toBe(true);
      expect(again.order).toEqual(results.find((result) => !result.replayed)!.order);
      expect((await orderState(orderId)).version).toBe(4);
      expect(await level(tenant.variantId)).toMatchObject({ onHand: 10, reserved: 2, version: 2 });
    });

    it('still packs a variant or product archived after confirmation', async () => {
      const orderId = await placeProcessingOrder([{ quantity: 2 }]);
      await db
        .update(productVariants)
        .set({ status: 'archived' })
        .where(eq(productVariants.id, tenant.variantId));
      await db
        .update(products)
        .set({ status: 'archived' })
        .where(eq(products.id, tenant.productId));
      expect((await pack(request(orderId))).order.fulfilmentStatus).toBe('packed');
    });

    it('leaves a packed order uncancellable by the existing cancel step and keeps its reservation', async () => {
      const orderId = await placeProcessingOrder([{ quantity: 2 }]);
      await pack(request(orderId));
      expect((await refusal(cancelOrder(db, request(orderId)))).kind).toBe('validation_failed');
      expect(await level(tenant.variantId)).toMatchObject({ onHand: 10, reserved: 2 });
      expect(await movementsOfKind('release')).toHaveLength(0);
    });

    it('leaves payments untouched', async () => {
      const orderId = await placeProcessingOrder([{ quantity: 2 }]);
      await addPaymentEntry(db, tenant, orderId, 'payment', 5_000);
      const result = await pack(request(orderId));
      expect(result.order.paymentStatus).toBe('partially_paid');
      expect(await db.select().from(orderPaymentEntries)).toHaveLength(1);
    });

    it.each([
      ['a new order', { status: 'new', fulfilmentStatus: 'unfulfilled' }],
      ['a confirmed order', { status: 'confirmed', fulfilmentStatus: 'unfulfilled' }],
      ['a confirmed, packed order', { status: 'confirmed', fulfilmentStatus: 'packed' }],
      ['a processing order already shipped', { status: 'processing', fulfilmentStatus: 'shipped' }],
      ['a shipped order', { status: 'shipped', fulfilmentStatus: 'shipped' }],
      ['an order returned to origin', { status: 'shipped', fulfilmentStatus: 'rto' }],
      ['a delivered order', { status: 'delivered', fulfilmentStatus: 'delivered' }],
      ['a cancelled order', { status: 'cancelled', fulfilmentStatus: 'unfulfilled' }],
      [
        'a returned order',
        { status: 'returned', fulfilmentStatus: 'delivered', returnStatus: 'received' },
      ],
    ] as const)('refuses %s and writes nothing', async (_label, state) => {
      const orderId = await placeProcessingOrder([{ quantity: 2 }]);
      await forceState(orderId, state);
      const before = await orderState(orderId);
      const variantBefore = await level(tenant.variantId);
      const ledgerBefore = await movements();
      expect(await refusal(pack(request(orderId)))).toEqual(NOT_PACKABLE);
      expect(await orderState(orderId)).toEqual(before);
      expect(await level(tenant.variantId)).toEqual(variantBefore);
      expect(await movements()).toHaveLength(ledgerBefore.length);
      await expectNoLeakedTransactions();
    });

    it('fails closed on a processing order without its reservation, and on a packed replay that lost it', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 2 }]);
      await forceState(orderId, { status: 'processing' });
      await expect(pack(request(orderId))).rejects.toThrow('order_ledger_inconsistent');
      await forceState(orderId, { fulfilmentStatus: 'packed' });
      await expect(packReplay(request(orderId))).rejects.toThrow('order_ledger_inconsistent');
      expect(await movements()).toHaveLength(0);
      await expectNoLeakedTransactions();
    });

    it('fails closed on a reservation of another quantity, an already deducted or released line, and a replay of those', async () => {
      const wrongQuantity = await placeOrder(tenant, [{ quantity: 3 }]);
      await forceState(wrongQuantity, { status: 'processing' });
      const [wrongLine] = await lineIds(wrongQuantity);
      await db.insert(stockMovements).values({
        workspaceId: tenant.workspaceId,
        variantId: tenant.variantId,
        orderItemId: wrongLine!,
        kind: 'reserve',
        quantity: 2,
      });
      await db
        .update(productVariants)
        .set({ reserved: 2 })
        .where(eq(productVariants.id, tenant.variantId));
      await expect(pack(request(wrongQuantity))).rejects.toThrow('order_ledger_inconsistent');

      for (const kind of ['release', 'deduct'] as const) {
        const orderId = await placeProcessingOrder([{ quantity: 1 }]);
        const [line] = await lineIds(orderId);
        await db.insert(stockMovements).values({
          workspaceId: tenant.workspaceId,
          variantId: tenant.variantId,
          orderItemId: line!,
          kind,
          quantity: 1,
        });
        await expect(pack(request(orderId))).rejects.toThrow('order_ledger_inconsistent');
        await forceState(orderId, { fulfilmentStatus: 'packed' });
        await expect(packReplay(request(orderId))).rejects.toThrow('order_ledger_inconsistent');
      }
      expect((await orderState(wrongQuantity)).fulfilmentStatus).toBe('unfulfilled');
      await expectNoLeakedTransactions();
    });

    it('fails closed when a variant’s reserved count cannot cover the lines’ reservations', async () => {
      const second = await addVariant(tenant, 10);
      const orderId = await placeProcessingOrder([
        { quantity: 2 },
        { quantity: 3, variantId: second },
      ]);
      await db.update(productVariants).set({ reserved: 1 }).where(eq(productVariants.id, second));
      const ledgerBefore = await movements();
      await expect(pack(request(orderId))).rejects.toThrow('order_stock_corrupt');
      expect(await orderState(orderId)).toMatchObject({
        status: 'processing',
        fulfilmentStatus: 'unfulfilled',
      });
      expect(await movements()).toEqual(ledgerBefore);
      expect(await level(second)).toMatchObject({ reserved: 1 });
      await expectNoLeakedTransactions();
    });

    it('refuses a member without orders.create, a removed actor, a foreign member and a foreign order', async () => {
      const orderId = await placeProcessingOrder([{ quantity: 1 }]);
      const foreignOrder = await placeProcessingOrder([{ quantity: 1 }], other);
      const readOnly: Permission[] = ['orders.read', 'inbox.read'];
      expect((await refusal(pack(request(orderId, { permissions: readOnly })))).kind).toBe(
        'forbidden'
      );
      expect((await refusal(pack(request(orderId, { memberId: other.memberId })))).kind).toBe(
        'forbidden'
      );
      const crossTenant = await refusal(pack(request(foreignOrder)));
      const missing = await refusal(pack(request(randomUUID())));
      expect(crossTenant).toEqual({ kind: 'not_found', fields: undefined });
      expect(crossTenant).toEqual(missing);
      await db
        .update(workspaceMembers)
        .set({ removedAt: new Date() })
        .where(eq(workspaceMembers.id, tenant.memberId));
      expect((await refusal(pack(request(orderId)))).kind).toBe('forbidden');
      for (const id of [orderId, foreignOrder]) {
        expect(await orderState(id)).toMatchObject({
          status: 'processing',
          fulfilmentStatus: 'unfulfilled',
        });
      }
      await expectNoLeakedTransactions();
    });

    it('returns the linked conversation only to a member with inbox.read, on pack and replay', async () => {
      const withoutInbox: Permission[] = AGENT.filter((permission) => permission !== 'inbox.read');
      const orderId = await placeProcessingOrder([{ quantity: 1 }]);
      const seen = await versionOf(orderId);
      const first = await pack(request(orderId, { permissions: withoutInbox }), seen);
      const replay = await pack(request(orderId, { permissions: withoutInbox }), seen);
      expect(first.order.conversationId).toBeNull();
      expect(replay.order.conversationId).toBeNull();
    });
  });

  describe('the full service chain', () => {
    it('runs confirmed, processing, packed, shipped and delivered with one deduct per line at shipment and no other stock movement', async () => {
      const second = await addVariant(tenant, 10);
      const lines: LineSpec[] = [
        { quantity: 3 },
        { quantity: 4, variantId: second },
        { quantity: 2 },
      ];
      const orderId = await placeOrder(tenant, lines);
      const lineList = await lineIds(orderId);
      const states = async () => {
        const { status, fulfilmentStatus, paymentStatus } = await orderState(orderId);
        return { status, fulfilmentStatus, paymentStatus };
      };
      const levels = async () => [await level(tenant.variantId), await level(second)];
      expect(await states()).toEqual({
        status: 'new',
        fulfilmentStatus: 'unfulfilled',
        paymentStatus: 'unpaid',
      });
      expect(await movements()).toHaveLength(0);

      await confirmOrder(db, request(orderId));
      expect(await states()).toMatchObject({
        status: 'confirmed',
        fulfilmentStatus: 'unfulfilled',
      });
      const afterConfirm = await movements();
      expect(afterConfirm).toHaveLength(3);
      expect(afterConfirm.every((row) => row.kind === 'reserve')).toBe(true);
      const heldLevels = await levels();
      expect(heldLevels).toMatchObject([
        { onHand: 10, reserved: 5 },
        { onHand: 10, reserved: 4 },
      ]);

      // Process and pack move only the order: the ledger and both variants are exactly as confirm left them.
      await processOrder(db, request(orderId));
      expect(await states()).toMatchObject({
        status: 'processing',
        fulfilmentStatus: 'unfulfilled',
      });
      const seenBeforePack = await versionOf(orderId);
      await pack(request(orderId), seenBeforePack);
      expect(await states()).toMatchObject({ status: 'processing', fulfilmentStatus: 'packed' });
      expect(await movements()).toEqual(afterConfirm);
      expect(await levels()).toEqual(heldLevels);

      // Duplicate process and pack calls are replays that still write nothing.
      expect((await processOrder(db, request(orderId))).replayed).toBe(true);
      expect((await pack(request(orderId), seenBeforePack)).replayed).toBe(true);
      expect(await movements()).toEqual(afterConfirm);

      const shipped = await shipOrder(db, request(orderId));
      expect(shipped.replayed).toBe(false);
      expect(await states()).toMatchObject({ status: 'shipped', fulfilmentStatus: 'shipped' });
      const deducts = await movementsOfKind('deduct');
      expect(deducts.map((row) => [row.orderItemId, row.variantId, row.quantity]).sort()).toEqual(
        [
          [lineList[0], tenant.variantId, 3],
          [lineList[1], second, 4],
          [lineList[2], tenant.variantId, 2],
        ].sort()
      );
      expect(await movements()).toHaveLength(6);
      expect((await movements()).every((row) => ['reserve', 'deduct'].includes(row.kind))).toBe(
        true
      );
      expect(await levels()).toMatchObject([
        { onHand: 5, reserved: 0 },
        { onHand: 6, reserved: 0 },
      ]);

      // A duplicate ship is a replay and deducts nothing more.
      expect((await shipOrder(db, request(orderId))).replayed).toBe(true);
      expect(await movementsOfKind('deduct')).toHaveLength(3);
      const afterShip = await levels();

      const delivered = await deliverOrder(db, request(orderId));
      expect(delivered.replayed).toBe(false);
      expect(await states()).toMatchObject({ status: 'delivered', fulfilmentStatus: 'delivered' });
      expect((await deliverOrder(db, request(orderId))).replayed).toBe(true);
      expect(await movements()).toHaveLength(6);
      expect(await levels()).toEqual(afterShip);
      await expectLedgerMatches(tenant.variantId, 10);
      await expectLedgerMatches(second, 10);

      // Every step left payments alone, and the terminal order accepts none of the earlier steps.
      expect(await db.select().from(orderPaymentEntries)).toHaveLength(0);
      expect((await states()).paymentStatus).toBe('unpaid');
      expect(await refusal(processOrder(db, request(orderId)))).toEqual(NOT_PROCESSABLE);
      expect(await refusal(pack(request(orderId)))).toEqual(NOT_PACKABLE);
      expect(await refusal(shipOrder(db, request(orderId)))).toEqual(NOT_SHIPPABLE);
      expect((await refusal(cancelOrder(db, request(orderId)))).kind).toBe('validation_failed');
      expect(await movements()).toHaveLength(6);
      await expectNoLeakedTransactions();
    });

    it('refuses the same chain for another workspace’s member and for a member without the permission', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 2 }]);
      const foreign = request(orderId, {}, other);
      const readOnly: Permission[] = ['orders.read'];
      for (const step of [
        confirmOrder,
        processOrder,
        (database: typeof db, packRequest: ShipOrderRequest) =>
          packOrder(database, { ...packRequest, expectedVersion: 1 }),
        shipOrder,
        deliverOrder,
      ] as const) {
        expect((await refusal(step(db, foreign))).kind).toBe('not_found');
        expect((await refusal(step(db, request(orderId, { permissions: readOnly })))).kind).toBe(
          'forbidden'
        );
      }
      expect(await orderState(orderId)).toMatchObject({
        status: 'new',
        fulfilmentStatus: 'unfulfilled',
      });
      expect(await movements()).toHaveLength(0);
    });
  });

  describe('shipping', () => {
    it('deducts each line’s reservation once, attributes it to the actor and moves status and fulfilment together', async () => {
      const orderId = await placeShippableOrder([{ quantity: 3 }, { quantity: 2 }]);
      expect(await level(tenant.variantId)).toMatchObject({ onHand: 10, reserved: 5, version: 2 });

      const result = await shipOrder(db, request(orderId));
      expect(result.replayed).toBe(false);
      expect(result.order).toMatchObject({
        id: orderId,
        status: 'shipped',
        fulfilmentStatus: 'shipped',
        returnStatus: 'none',
        paymentStatus: 'unpaid',
      });
      expect(await orderState(orderId)).toMatchObject({
        status: 'shipped',
        fulfilmentStatus: 'shipped',
        version: 5,
      });
      expect(await level(tenant.variantId)).toMatchObject({ onHand: 5, reserved: 0, version: 3 });

      const lines = await lineIds(orderId);
      const deducts = await movementsOfKind('deduct');
      expect(deducts.map((row) => [row.orderItemId, row.quantity]).sort()).toEqual(
        [
          [lines[0], 3],
          [lines[1], 2],
        ].sort()
      );
      for (const deduct of deducts) {
        expect(deduct).toMatchObject({
          workspaceId: tenant.workspaceId,
          variantId: tenant.variantId,
          createdByMemberId: tenant.memberId,
          inspected: false,
        });
      }
      // The reservation history stays; the deduction is a new immutable row beside it, and nothing was released.
      expect(await movementsOfKind('reserve')).toHaveLength(2);
      expect(await movementsOfKind('release')).toHaveLength(0);
      await expectLedgerMatches(tenant.variantId, 10);
    });

    it('deducts per variant across a multi-variant order and leaves other orders’ reservations alone', async () => {
      const second = await addVariant(tenant, 10);
      const kept = await placeShippableOrder([{ quantity: 2 }]);
      const orderId = await placeShippableOrder([
        { quantity: 1 },
        { quantity: 4, variantId: second },
        { quantity: 2, variantId: second },
      ]);
      await shipOrder(db, request(orderId));
      expect(await level(tenant.variantId)).toMatchObject({ onHand: 9, reserved: 2 });
      expect(await level(second)).toMatchObject({ onHand: 4, reserved: 0 });
      expect((await orderState(kept)).status).toBe('processing');
      expect(await movementsOfKind('deduct')).toHaveLength(3);
      await expectLedgerMatches(tenant.variantId, 10);
      await expectLedgerMatches(second, 10);
    });

    it('still ships a variant or product archived after confirmation', async () => {
      const orderId = await placeShippableOrder([{ quantity: 2 }]);
      await db
        .update(productVariants)
        .set({ status: 'archived' })
        .where(eq(productVariants.id, tenant.variantId));
      await db
        .update(products)
        .set({ status: 'archived' })
        .where(eq(products.id, tenant.productId));
      expect((await shipOrder(db, request(orderId))).order.status).toBe('shipped');
      expect(await level(tenant.variantId)).toMatchObject({ onHand: 8, reserved: 0 });
    });

    it('never deducts twice: a replay and many repeats write nothing', async () => {
      const orderId = await placeShippableOrder([{ quantity: 3 }]);
      const first = await shipOrder(db, request(orderId));
      const second = await shipOrder(db, request(orderId));
      expect(second.replayed).toBe(true);
      expect(second.order).toEqual(first.order);
      for (let attempt = 0; attempt < 4; attempt++) {
        await shipOrder(db, request(orderId));
      }
      expect(await orderState(orderId)).toMatchObject({ status: 'shipped', version: 5 });
      expect(await level(tenant.variantId)).toMatchObject({ onHand: 7, reserved: 0, version: 3 });
      expect(await movementsOfKind('deduct')).toHaveLength(1);
      await expectLedgerMatches(tenant.variantId, 10);
    });

    it('serialises concurrent shipments of one order so exactly one deducts', async () => {
      const orderId = await placeShippableOrder([{ quantity: 4 }]);
      const results = await Promise.all([
        shipOrder(db, request(orderId)),
        shipOrder(db, request(orderId)),
        shipOrder(db, request(orderId)),
      ]);
      expect(results.filter((result) => !result.replayed)).toHaveLength(1);
      expect(await level(tenant.variantId)).toMatchObject({ onHand: 6, reserved: 0 });
      expect(await movementsOfKind('deduct')).toHaveLength(1);
      await expectLedgerMatches(tenant.variantId, 10);
    });

    it('ships two orders that share variants in opposite line order concurrently without a deadlock', async () => {
      const second = await addVariant(tenant, 10);
      const one = await placeShippableOrder([{ quantity: 1 }, { quantity: 1, variantId: second }]);
      const two = await placeShippableOrder([{ quantity: 2, variantId: second }, { quantity: 2 }]);
      await Promise.all([shipOrder(db, request(one)), shipOrder(db, request(two))]);
      expect(await level(tenant.variantId)).toMatchObject({ onHand: 7, reserved: 0 });
      expect(await level(second)).toMatchObject({ onHand: 7, reserved: 0 });
      await expectLedgerMatches(tenant.variantId, 10);
      await expectLedgerMatches(second, 10);
      await expectNoLeakedTransactions();
    });

    it('lets stock that was deducted stay deducted: a cancel of the shipped order is refused', async () => {
      const orderId = await placeShippableOrder([{ quantity: 2 }]);
      await shipOrder(db, request(orderId));
      const cancel = await refusal(cancelOrder(db, request(orderId)));
      expect(cancel.kind).toBe('validation_failed');
      expect(await level(tenant.variantId)).toMatchObject({ onHand: 8, reserved: 0 });
      expect(await movementsOfKind('release')).toHaveLength(0);
    });
  });

  describe('shipping refused states', () => {
    it.each([
      ['a new order', { status: 'new', fulfilmentStatus: 'unfulfilled' }],
      ['a confirmed, packed order', { status: 'confirmed', fulfilmentStatus: 'packed' }],
      [
        'a processing order that is not packed',
        { status: 'processing', fulfilmentStatus: 'unfulfilled' },
      ],
      ['an order returned to origin', { status: 'shipped', fulfilmentStatus: 'rto' }],
      ['a delivered order', { status: 'delivered', fulfilmentStatus: 'delivered' }],
      ['a cancelled order', { status: 'cancelled', fulfilmentStatus: 'unfulfilled' }],
      [
        'a returned order',
        { status: 'returned', fulfilmentStatus: 'delivered', returnStatus: 'received' },
      ],
    ] as const)('refuses %s and writes nothing', async (_label, state) => {
      const orderId = await placeShippableOrder([{ quantity: 3 }]);
      await forceState(orderId, state);
      const before = await orderState(orderId);
      const variantBefore = await level(tenant.variantId);
      const ledgerBefore = await movements();

      expect(await refusal(shipOrder(db, request(orderId)))).toEqual(NOT_SHIPPABLE);
      expect(await orderState(orderId)).toEqual(before);
      expect(await level(tenant.variantId)).toEqual(variantBefore);
      expect(await movements()).toHaveLength(ledgerBefore.length);
      await expectNoLeakedTransactions();
    });

    it('refuses to ship an order that was cancelled and released', async () => {
      const orderId = await placeShippableOrder([{ quantity: 2 }]);
      await forceState(orderId, { status: 'confirmed', fulfilmentStatus: 'unfulfilled' });
      await cancelOrder(db, request(orderId));
      expect(await refusal(shipOrder(db, request(orderId)))).toEqual(NOT_SHIPPABLE);
      expect(await movementsOfKind('deduct')).toHaveLength(0);
      expect(await level(tenant.variantId)).toMatchObject({ onHand: 10, reserved: 0 });
    });
  });

  describe('delivery', () => {
    it('moves a shipped order to delivered with no stock movement and no variant write', async () => {
      const orderId = await placeShippableOrder([{ quantity: 3 }]);
      await shipOrder(db, request(orderId));
      const variantBefore = await level(tenant.variantId);
      const ledgerBefore = await movements();

      const result = await deliverOrder(db, request(orderId));
      expect(result.replayed).toBe(false);
      expect(result.order).toMatchObject({ status: 'delivered', fulfilmentStatus: 'delivered' });
      expect(await orderState(orderId)).toMatchObject({
        status: 'delivered',
        fulfilmentStatus: 'delivered',
        returnStatus: 'none',
        version: 6,
      });
      expect(await level(tenant.variantId)).toEqual(variantBefore);
      expect(await movements()).toHaveLength(ledgerBefore.length);
      await expectLedgerMatches(tenant.variantId, 10);
    });

    it('replays a delivered order with the same answer and writes nothing', async () => {
      const orderId = await placeShippableOrder([{ quantity: 2 }]);
      await shipOrder(db, request(orderId));
      const first = await deliverOrder(db, request(orderId));
      const second = await deliverOrder(db, request(orderId));
      expect(second.replayed).toBe(true);
      expect(second.order).toEqual(first.order);
      expect((await orderState(orderId)).version).toBe(6);
    });

    it('serialises concurrent deliveries so exactly one moves the order', async () => {
      const orderId = await placeShippableOrder([{ quantity: 2 }]);
      await shipOrder(db, request(orderId));
      const results = await Promise.all([
        deliverOrder(db, request(orderId)),
        deliverOrder(db, request(orderId)),
      ]);
      expect(results.filter((result) => !result.replayed)).toHaveLength(1);
      expect((await orderState(orderId)).version).toBe(6);
    });

    it.each([
      ['a new order', { status: 'new', fulfilmentStatus: 'unfulfilled' }],
      ['a confirmed order', { status: 'confirmed', fulfilmentStatus: 'unfulfilled' }],
      ['a processing, packed order', { status: 'processing', fulfilmentStatus: 'packed' }],
      ['an order returned to origin', { status: 'shipped', fulfilmentStatus: 'rto' }],
      ['a cancelled order', { status: 'cancelled', fulfilmentStatus: 'unfulfilled' }],
      [
        'a returned order',
        { status: 'returned', fulfilmentStatus: 'delivered', returnStatus: 'received' },
      ],
    ] as const)('refuses %s and writes nothing', async (_label, state) => {
      const orderId = await placeShippableOrder([{ quantity: 2 }]);
      await shipOrder(db, request(orderId));
      await forceState(orderId, state);
      const before = await orderState(orderId);
      const ledgerBefore = await movements();

      expect(await refusal(deliverOrder(db, request(orderId)))).toEqual(NOT_DELIVERABLE);
      expect(await orderState(orderId)).toEqual(before);
      expect(await movements()).toHaveLength(ledgerBefore.length);
    });
  });

  describe('payments are left alone', () => {
    it('keeps payment status and ledger through shipping and delivery and records no refund', async () => {
      const orderId = await placeShippableOrder([{ quantity: 2 }]);
      await addPaymentEntry(db, tenant, orderId, 'payment', 5_000);
      expect((await orderState(orderId)).paymentStatus).toBe('partially_paid');

      const shipped = await shipOrder(db, request(orderId));
      expect(shipped.order.paymentStatus).toBe('partially_paid');
      const delivered = await deliverOrder(db, request(orderId));
      expect(delivered.order.paymentStatus).toBe('partially_paid');

      const entries = await db.select().from(orderPaymentEntries);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ kind: 'payment', amountMinor: 5_000 });
    });

    it('does not mark an unpaid order paid or a paid order refunded', async () => {
      const unpaid = await placeShippableOrder([{ quantity: 1 }]);
      const paid = await placeShippableOrder([{ quantity: 1 }]);
      const [{ total }] = (await db
        .select({ total: orders.totalMinor })
        .from(orders)
        .where(eq(orders.id, paid))) as [{ total: number }];
      await addPaymentEntry(db, tenant, paid, 'payment', total);
      for (const orderId of [unpaid, paid]) {
        await shipOrder(db, request(orderId));
        await deliverOrder(db, request(orderId));
      }
      expect((await orderState(unpaid)).paymentStatus).toBe('unpaid');
      expect((await orderState(paid)).paymentStatus).toBe('paid');
      expect(await db.select().from(orderPaymentEntries)).toHaveLength(1);
    });
  });

  describe('data faults fail closed', () => {
    /** Asserts nothing changed for the order and no transaction leaked. */
    async function expectUntouched(
      orderId: string,
      status: string,
      ledgerRows: number,
      variantId = tenant.variantId
    ) {
      expect((await orderState(orderId)).status).toBe(status);
      expect(await movements()).toHaveLength(ledgerRows);
      expect((await level(variantId)).onHand).toBe(10);
      await expectNoLeakedTransactions();
    }

    /** Inserts a raw ledger row for a line. */
    async function addMovement(orderItemId: string, kind: Kind, quantity: number) {
      await db.insert(stockMovements).values({
        workspaceId: tenant.workspaceId,
        variantId: tenant.variantId,
        orderItemId,
        kind,
        quantity,
        inspected: kind === 'restock',
      });
    }

    it('refuses to ship a processing order that lacks its reservation rows', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 3 }]);
      await forceState(orderId, { status: 'processing', fulfilmentStatus: 'packed' });
      await expect(shipOrder(db, request(orderId))).rejects.toThrow('order_ledger_inconsistent');
      await expectUntouched(orderId, 'processing', 0);
    });

    it('refuses an order where only some lines hold a reservation', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 1 }, { quantity: 2 }]);
      await forceState(orderId, { status: 'processing', fulfilmentStatus: 'packed' });
      const [line] = await lineIds(orderId);
      await addMovement(line!, 'reserve', 1);
      await db
        .update(productVariants)
        .set({ reserved: 1 })
        .where(eq(productVariants.id, tenant.variantId));
      await expect(shipOrder(db, request(orderId))).rejects.toThrow('order_ledger_inconsistent');
      await expectUntouched(orderId, 'processing', 1);
    });

    it('refuses a reservation whose quantity differs from the line', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 3 }]);
      await forceState(orderId, { status: 'processing', fulfilmentStatus: 'packed' });
      const [line] = await lineIds(orderId);
      await addMovement(line!, 'reserve', 2);
      await db
        .update(productVariants)
        .set({ reserved: 2 })
        .where(eq(productVariants.id, tenant.variantId));
      await expect(shipOrder(db, request(orderId))).rejects.toThrow('order_ledger_inconsistent');
      await expectUntouched(orderId, 'processing', 1);
    });

    it('refuses an order whose reservation was already released, deducted or restocked', async () => {
      for (const kind of ['release', 'deduct', 'restock'] as const) {
        const orderId = await placeShippableOrder([{ quantity: 1 }]);
        const [line] = await lineIds(orderId);
        await addMovement(line!, kind, 1);
        await expect(shipOrder(db, request(orderId))).rejects.toThrow('order_ledger_inconsistent');
        expect((await orderState(orderId)).status).toBe('processing');
      }
      expect(await movementsOfKind('deduct')).toHaveLength(1);
      await expectNoLeakedTransactions();
    });

    it('refuses to replay a shipped order that has no deduction, and to deliver it', async () => {
      const orderId = await placeShippableOrder([{ quantity: 2 }]);
      await forceState(orderId, { status: 'shipped', fulfilmentStatus: 'shipped' });
      await expect(shipOrder(db, request(orderId))).rejects.toThrow('order_ledger_inconsistent');
      await expect(deliverOrder(db, request(orderId))).rejects.toThrow('order_ledger_inconsistent');
      await forceState(orderId, { status: 'delivered', fulfilmentStatus: 'delivered' });
      await expect(deliverOrder(db, request(orderId))).rejects.toThrow('order_ledger_inconsistent');
      expect((await orderState(orderId)).status).toBe('delivered');
      expect(await movementsOfKind('deduct')).toHaveLength(0);
      await expectNoLeakedTransactions();
    });

    it('refuses to deliver when only some lines were deducted', async () => {
      const orderId = await placeShippableOrder([{ quantity: 1 }, { quantity: 2 }]);
      const [line] = await lineIds(orderId);
      await addMovement(line!, 'deduct', 1);
      await forceState(orderId, { status: 'shipped', fulfilmentStatus: 'shipped' });
      await expect(deliverOrder(db, request(orderId))).rejects.toThrow('order_ledger_inconsistent');
      expect((await orderState(orderId)).status).toBe('shipped');
    });

    it('refuses when a variant’s reserved count cannot cover the recorded reservation and rolls everything back', async () => {
      const second = await addVariant(tenant, 10);
      const orderId = await placeShippableOrder([
        { quantity: 2 },
        { quantity: 3, variantId: second },
      ]);
      // The second variant's counter was corrupted; the first is healthy and must not be deducted alone.
      await db.update(productVariants).set({ reserved: 1 }).where(eq(productVariants.id, second));
      const first = await level(tenant.variantId);

      await expect(shipOrder(db, request(orderId))).rejects.toThrow('order_stock_corrupt');
      expect((await orderState(orderId)).status).toBe('processing');
      expect(await level(tenant.variantId)).toEqual(first);
      expect(await level(second)).toMatchObject({ onHand: 10, reserved: 1 });
      expect(await movementsOfKind('deduct')).toHaveLength(0);
      await expectNoLeakedTransactions();
    });
  });

  describe('access and tenancy', () => {
    it('refuses a member without orders.create before touching the order', async () => {
      const orderId = await placeShippableOrder([{ quantity: 1 }]);
      const readOnly: Permission[] = ['orders.read', 'inbox.read'];
      const blocked = { kind: 'forbidden', fields: undefined };
      expect(await refusal(shipOrder(db, request(orderId, { permissions: readOnly })))).toEqual(
        blocked
      );
      expect(await refusal(deliverOrder(db, request(orderId, { permissions: readOnly })))).toEqual(
        blocked
      );
      expect((await orderState(orderId)).status).toBe('processing');
      expect(await movementsOfKind('deduct')).toHaveLength(0);
    });

    it('refuses an actor who was removed from the workspace', async () => {
      const orderId = await placeShippableOrder([{ quantity: 1 }]);
      await db
        .update(workspaceMembers)
        .set({ removedAt: new Date() })
        .where(eq(workspaceMembers.id, tenant.memberId));
      expect((await refusal(shipOrder(db, request(orderId)))).kind).toBe('forbidden');
      expect((await refusal(deliverOrder(db, request(orderId)))).kind).toBe('forbidden');
      expect((await orderState(orderId)).status).toBe('processing');
      expect(await movementsOfKind('deduct')).toHaveLength(0);
    });

    it('refuses a member of another workspace acting on this workspace’s order', async () => {
      const orderId = await placeShippableOrder([{ quantity: 2 }]);
      const foreignActor = request(orderId, { memberId: other.memberId });
      expect((await refusal(shipOrder(db, foreignActor))).kind).toBe('forbidden');
      expect((await refusal(deliverOrder(db, foreignActor))).kind).toBe('forbidden');
      expect((await orderState(orderId)).status).toBe('processing');
      expect(await level(tenant.variantId)).toMatchObject({ onHand: 10, reserved: 2 });
    });

    it('treats another workspace’s order exactly like a missing one and changes nothing', async () => {
      const foreignOrder = await placeShippableOrder([{ quantity: 2 }], other);
      const ownOrder = await placeShippableOrder([{ quantity: 1 }]);
      const crossTenant = await refusal(shipOrder(db, request(foreignOrder)));
      const missing = await refusal(shipOrder(db, request(randomUUID())));
      expect(crossTenant).toEqual({ kind: 'not_found', fields: undefined });
      expect(crossTenant).toEqual(missing);
      expect(await refusal(deliverOrder(db, request(foreignOrder)))).toEqual(crossTenant);

      expect((await orderState(foreignOrder)).status).toBe('processing');
      expect(await level(other.variantId)).toMatchObject({ onHand: 10, reserved: 2 });
      expect((await orderState(ownOrder)).status).toBe('processing');
      expect(await level(tenant.variantId)).toMatchObject({ onHand: 10, reserved: 1 });
      expect(await movementsOfKind('deduct')).toHaveLength(0);
      await expectNoLeakedTransactions();
    });

    it('lets each workspace ship its own orders independently', async () => {
      const mine = await placeShippableOrder([{ quantity: 2 }]);
      const theirs = await placeShippableOrder([{ quantity: 4 }], other);
      await shipOrder(db, request(mine));
      expect(await level(tenant.variantId)).toMatchObject({ onHand: 8, reserved: 0 });
      expect(await level(other.variantId)).toMatchObject({ onHand: 10, reserved: 4 });
      await shipOrder(db, request(theirs, {}, other));
      expect(await level(other.variantId)).toMatchObject({ onHand: 6, reserved: 0 });
      const deducts = await movementsOfKind('deduct');
      expect(new Set(deducts.map((row) => row.workspaceId))).toEqual(
        new Set([tenant.workspaceId, other.workspaceId])
      );
    });

    it('returns the linked conversation only to a member with inbox.read, on ship, deliver and replay', async () => {
      const withoutInbox: Permission[] = AGENT.filter((permission) => permission !== 'inbox.read');
      const orderId = await placeShippableOrder([{ quantity: 1 }]);
      const shipped = await shipOrder(db, request(orderId, { permissions: withoutInbox }));
      const replay = await shipOrder(db, request(orderId, { permissions: withoutInbox }));
      const delivered = await deliverOrder(db, request(orderId, { permissions: withoutInbox }));
      expect(shipped.order.conversationId).toBeNull();
      expect(replay.order.conversationId).toBeNull();
      expect(delivered.order.conversationId).toBeNull();
    });
  });
});
