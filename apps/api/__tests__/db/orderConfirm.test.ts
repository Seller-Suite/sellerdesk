import { randomUUID } from 'node:crypto';

import { WorkspaceRole, permissionsForRole, type Permission } from '@repo/contracts';
import {
  orderItems,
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
import { receive } from '../../src/modules/inbox/messages';
import { getOrder, listOrders } from '../../src/modules/orders/readOrders';
import { createOrderRoutes } from '../../src/modules/orders/routes';
import type { ConfirmOrderRequest } from '../../src/modules/orders/types';
import { buildOrder, orderTenant, type OrderTenant } from '../utils/orderFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';
import { UNUSED_FULFILMENT_STEPS } from '../utils/fulfilmentRouteStubs';

const AGENT = permissionsForRole(WorkspaceRole.AGENT);

type LineSpec = { quantity: number; variantId?: string };

describe('order confirmation and stock reservation (real Postgres)', () => {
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
  async function addVariant(owner: OrderTenant, onHand: number, reserved = 0) {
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
        reserved,
      })
      .returning();
    return variant!.id;
  }

  /** Inserts a new order whose lines point at the given variants (default: the tenant's own). */
  async function placeOrder(owner: OrderTenant, lines: LineSpec[], conversationId?: string) {
    const built = buildOrder(owner, lines);
    return db.transaction(async (tx) => {
      const rows = await tx.execute<{ allocate_order_sequence: number }>(
        sql`select allocate_order_sequence(${owner.workspaceId}::uuid)`
      );
      const [order] = await tx
        .insert(orders)
        .values({
          ...built.order,
          conversationId: conversationId ?? null,
          orderSequence: rows[0]!.allocate_order_sequence,
        })
        .returning();
      const items = built
        .items(order!.id)
        .map((item, index) => ({ ...item, variantId: lines[index]!.variantId ?? owner.variantId }));
      await tx.insert(orderItems).values(items);
      return order!.id;
    });
  }

  /** Creates a synthetic inbound conversation in the tenant's workspace and returns its id. */
  async function seedConversation(owner: OrderTenant) {
    const receipt = await receive(owner.workspaceId, db, {
      channelId: owner.channelId,
      providerMessageId: randomUUID(),
      kind: 'text',
      origin: 'customer',
      content: 'Hello',
      identityRef: '9199' + Math.floor(Math.random() * 1e8),
      providerCreatedAt: new Date(Date.now() - 1000),
    });
    if (receipt.status !== 'inserted') throw new Error('Fixture failed');
    return receipt.conversationId;
  }

  /** A confirm request as the route would build it for the tenant's member. */
  function request(
    orderId: string,
    overrides: Partial<ConfirmOrderRequest> = {},
    owner: OrderTenant = tenant
  ): ConfirmOrderRequest {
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

  /** Every ledger row of the database, oldest first. */
  function movements() {
    return db.select().from(stockMovements);
  }

  /** The stored status and version of an order. */
  async function orderState(orderId: string) {
    const [row] = await db
      .select({ status: orders.status, version: orders.version })
      .from(orders)
      .where(eq(orders.id, orderId));
    return row!;
  }

  /** The error a refused confirmation threw, as its kind and fields. */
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

  /** Asserts the ledger explains every reservation: per variant, reserved equals the sum of reserve rows. */
  async function expectLedgerMatchesReserved(variantIds: string[]) {
    for (const variantId of variantIds) {
      const [sum] = await db
        .select({ total: sql<number>`coalesce(sum(${stockMovements.quantity}), 0)::int` })
        .from(stockMovements)
        .where(and(eq(stockMovements.variantId, variantId), eq(stockMovements.kind, 'reserve')));
      expect((await level(variantId)).reserved).toBe(sum!.total);
    }
  }

  describe('the transition', () => {
    it('confirms a new order, reserves each line once and records who did it', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 3 }]);
      const result = await confirmOrder(db, request(orderId));

      expect(result.replayed).toBe(false);
      expect(result.order).toMatchObject({
        id: orderId,
        status: 'confirmed',
        paymentStatus: 'unpaid',
        fulfilmentStatus: 'unfulfilled',
        returnStatus: 'none',
      });
      expect(await orderState(orderId)).toEqual({ status: 'confirmed', version: 2 });
      expect(await level(tenant.variantId)).toMatchObject({ onHand: 10, reserved: 3, version: 2 });
      const ledger = await movements();
      expect(ledger).toHaveLength(1);
      expect(ledger[0]).toMatchObject({
        workspaceId: tenant.workspaceId,
        variantId: tenant.variantId,
        kind: 'reserve',
        quantity: 3,
        inspected: false,
        reason: null,
        createdByMemberId: tenant.memberId,
      });
      await expectLedgerMatchesReserved([tenant.variantId]);
    });

    it('does not deduct on-hand stock or touch payment', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 4 }]);
      await confirmOrder(db, request(orderId));
      expect((await level(tenant.variantId)).onHand).toBe(10);
    });

    it('reserves several variants in one confirmation', async () => {
      const second = await addVariant(tenant, 5);
      const orderId = await placeOrder(tenant, [
        { quantity: 2 },
        { quantity: 5, variantId: second },
      ]);
      await confirmOrder(db, request(orderId));
      expect((await level(tenant.variantId)).reserved).toBe(2);
      expect((await level(second)).reserved).toBe(5);
      expect(await movements()).toHaveLength(2);
      await expectLedgerMatchesReserved([tenant.variantId, second]);
    });
  });

  describe('stock checks', () => {
    it('refuses when the variant has too little stock, and changes nothing', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 11 }]);
      expect(await refusal(confirmOrder(db, request(orderId)))).toEqual({
        kind: 'validation_failed',
        fields: { 'lines.0.quantity': 'Not enough stock is available.' },
      });
      expect(await orderState(orderId)).toEqual({ status: 'new', version: 1 });
      expect(await level(tenant.variantId)).toMatchObject({ reserved: 0, version: 1 });
      expect(await movements()).toHaveLength(0);
    });

    it('allows exactly the unreserved stock and counts existing reservations against it', async () => {
      const variantId = await addVariant(tenant, 10, 8);
      const tooMany = await placeOrder(tenant, [{ quantity: 3, variantId }]);
      expect((await refusal(confirmOrder(db, request(tooMany)))).kind).toBe('validation_failed');
      const fits = await placeOrder(tenant, [{ quantity: 2, variantId }]);
      await confirmOrder(db, request(fits));
      expect((await level(variantId)).reserved).toBe(10);
    });

    it('checks the combined quantity of duplicate lines of one variant', async () => {
      const variantId = await addVariant(tenant, 5);
      const orderId = await placeOrder(tenant, [
        { quantity: 3, variantId },
        { quantity: 3, variantId },
      ]);
      expect(await refusal(confirmOrder(db, request(orderId)))).toEqual({
        kind: 'validation_failed',
        fields: {
          'lines.0.quantity': 'Not enough stock is available.',
          'lines.1.quantity': 'Not enough stock is available.',
        },
      });
      expect(await level(variantId)).toMatchObject({ reserved: 0 });
      expect(await movements()).toHaveLength(0);
    });

    it('reserves duplicate lines once per line when the combined quantity fits', async () => {
      const variantId = await addVariant(tenant, 6);
      const orderId = await placeOrder(tenant, [
        { quantity: 3, variantId },
        { quantity: 3, variantId },
      ]);
      await confirmOrder(db, request(orderId));
      expect((await level(variantId)).reserved).toBe(6);
      const ledger = await movements();
      expect(ledger).toHaveLength(2);
      expect(new Set(ledger.map((row) => row.orderItemId)).size).toBe(2);
      await expectLedgerMatchesReserved([variantId]);
    });

    it('is all or nothing: one short variant leaves the others unreserved', async () => {
      const scarce = await addVariant(tenant, 1);
      const orderId = await placeOrder(tenant, [
        { quantity: 2 },
        { quantity: 2, variantId: scarce },
      ]);
      expect(await refusal(confirmOrder(db, request(orderId)))).toEqual({
        kind: 'validation_failed',
        fields: { 'lines.1.quantity': 'Not enough stock is available.' },
      });
      expect((await level(tenant.variantId)).reserved).toBe(0);
      expect(await movements()).toHaveLength(0);
      expect((await orderState(orderId)).status).toBe('new');
    });
  });

  describe('state', () => {
    it.each(['cancelled', 'processing'] as const)(
      'refuses an order that is %s and reserves nothing',
      async (status) => {
        const orderId = await placeOrder(tenant, [{ quantity: 1 }]);
        await db.update(orders).set({ status }).where(eq(orders.id, orderId));
        expect(await refusal(confirmOrder(db, request(orderId)))).toEqual({
          kind: 'validation_failed',
          fields: { status: 'This order can no longer be confirmed.' },
        });
        expect((await orderState(orderId)).status).toBe(status);
        expect(await movements()).toHaveLength(0);
        expect((await level(tenant.variantId)).reserved).toBe(0);
      }
    );

    it('replays an already confirmed order without a second reservation', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 3 }]);
      const first = await confirmOrder(db, request(orderId));
      const second = await confirmOrder(db, request(orderId));
      expect(second.replayed).toBe(true);
      expect(second.order).toEqual(first.order);
      expect(await orderState(orderId)).toEqual({ status: 'confirmed', version: 2 });
      expect(await level(tenant.variantId)).toMatchObject({ reserved: 3, version: 2 });
      expect(await movements()).toHaveLength(1);
    });

    it('fails loudly, instead of replaying, when a confirmed order lacks its reservation', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 3 }]);
      await db.update(orders).set({ status: 'confirmed' }).where(eq(orders.id, orderId));
      await expect(confirmOrder(db, request(orderId))).rejects.toThrow('order_reservation_missing');
      // The failed transaction must roll back and release its connection and locks, not leak.
      const open = await db.execute<{ total: number }>(
        sql`select count(*)::int as total from pg_stat_activity where datname = current_database() and state like 'idle in transaction%'`
      );
      expect(open[0]!.total).toBe(0);
      const locked = await db.execute<{ total: number }>(
        sql`select count(*)::int as total from pg_locks where locktype = 'transactionid' and not granted`
      );
      expect(locked[0]!.total).toBe(0);
    });

    it('returns the linked conversation only to a member with inbox.read, on first confirm and replay', async () => {
      const conversationId = await seedConversation(tenant);
      const withoutInbox: Permission[] = AGENT.filter((permission) => permission !== 'inbox.read');
      const hidden = await placeOrder(tenant, [{ quantity: 1 }], conversationId);
      const shown = await placeOrder(tenant, [{ quantity: 1 }], conversationId);

      const first = await confirmOrder(db, request(hidden, { permissions: withoutInbox }));
      const replay = await confirmOrder(db, request(hidden, { permissions: withoutInbox }));
      expect(first.order.conversationId).toBeNull();
      expect(replay.order.conversationId).toBeNull();
      // The same order, read again by a member who may see the inbox, still carries the link.
      const visibleReplay = await confirmOrder(db, request(hidden));
      expect(visibleReplay.order.conversationId).toBe(conversationId);

      const visible = await confirmOrder(db, request(shown));
      expect(visible.order.conversationId).toBe(conversationId);
    });
  });

  describe('access', () => {
    it('refuses a member without orders.create before touching the order', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 1 }]);
      const readOnly: Permission[] = ['orders.read', 'inbox.read'];
      expect(await refusal(confirmOrder(db, request(orderId, { permissions: readOnly })))).toEqual({
        kind: 'forbidden',
        fields: undefined,
      });
      expect((await orderState(orderId)).status).toBe('new');
      expect(await movements()).toHaveLength(0);
    });

    it('treats another workspace’s order exactly like a missing one', async () => {
      const foreignOrder = await placeOrder(other, [{ quantity: 1 }]);
      const crossTenant = await refusal(confirmOrder(db, request(foreignOrder)));
      const missing = await refusal(confirmOrder(db, request(randomUUID())));
      expect(crossTenant).toEqual({ kind: 'not_found', fields: undefined });
      expect(crossTenant).toEqual(missing);
      expect((await orderState(foreignOrder)).status).toBe('new');
      expect(await level(other.variantId)).toMatchObject({ reserved: 0 });
      expect(await movements()).toHaveLength(0);
    });

    it('lets each workspace confirm its own orders independently', async () => {
      const mine = await placeOrder(tenant, [{ quantity: 2 }]);
      const theirs = await placeOrder(other, [{ quantity: 4 }]);
      await confirmOrder(db, request(mine));
      await confirmOrder(db, request(theirs, {}, other));
      expect((await level(tenant.variantId)).reserved).toBe(2);
      expect((await level(other.variantId)).reserved).toBe(4);
    });
  });

  describe('concurrency', () => {
    it('reserves once when the same order is confirmed by many requests at once', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 3 }, { quantity: 2 }]);
      const results = await Promise.all(
        Array.from({ length: 10 }, () => confirmOrder(db, request(orderId)))
      );
      expect(results.filter((result) => !result.replayed)).toHaveLength(1);
      expect(results.filter((result) => result.replayed)).toHaveLength(9);
      expect(await level(tenant.variantId)).toMatchObject({ reserved: 5, version: 2 });
      expect(await movements()).toHaveLength(2);
      expect(await orderState(orderId)).toEqual({ status: 'confirmed', version: 2 });
    });

    it('never oversells when orders compete for the same stock', async () => {
      const variantId = await addVariant(tenant, 5);
      const orderIds = await Promise.all(
        Array.from({ length: 6 }, () => placeOrder(tenant, [{ quantity: 2, variantId }]))
      );
      const outcomes = await Promise.allSettled(
        orderIds.map((orderId) => confirmOrder(db, request(orderId)))
      );
      const accepted = outcomes.filter((outcome) => outcome.status === 'fulfilled');
      const refused = outcomes.filter((outcome) => outcome.status === 'rejected');
      expect(accepted).toHaveLength(2);
      expect(refused).toHaveLength(4);
      for (const outcome of refused) {
        expect((outcome as PromiseRejectedResult).reason).toMatchObject({
          kind: 'validation_failed',
        });
      }
      expect(await level(variantId)).toMatchObject({ onHand: 5, reserved: 4 });
      expect(await movements()).toHaveLength(2);
      await expectLedgerMatchesReserved([variantId]);
    });

    it('does not deadlock when orders list the same variants in opposite orders', async () => {
      const first = tenant.variantId;
      const second = await addVariant(tenant, 100);
      await db.update(productVariants).set({ onHand: 100 }).where(eq(productVariants.id, first));
      const orderIds = await Promise.all(
        Array.from({ length: 8 }, (_, index) =>
          placeOrder(
            tenant,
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
        )
      );
      const results = await Promise.all(
        orderIds.map((orderId) => confirmOrder(db, request(orderId)))
      );
      expect(results.every((result) => !result.replayed)).toBe(true);
      expect((await level(first)).reserved).toBe(8);
      expect((await level(second)).reserved).toBe(8);
      expect(await movements()).toHaveLength(16);
      await expectLedgerMatchesReserved([first, second]);
    });

    it('serialises concurrent confirmations of different orders per variant without losing updates', async () => {
      const orderIds = await Promise.all(
        Array.from({ length: 5 }, () => placeOrder(tenant, [{ quantity: 2 }]))
      );
      await Promise.all(orderIds.map((orderId) => confirmOrder(db, request(orderId))));
      expect(await level(tenant.variantId)).toMatchObject({ onHand: 10, reserved: 10 });
      await expectLedgerMatchesReserved([tenant.variantId]);
    });
  });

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

  /** Runs `work` inside a transaction that stays open until the returned `release` is called; resolves `ready` once `work` is done. */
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

  describe('archived catalog at confirmation', () => {
    it('refuses and reserves nothing when a variant was archived after the order was placed', async () => {
      const extra = await addVariant(tenant, 10);
      const orderId = await placeOrder(tenant, [
        { quantity: 1 },
        { quantity: 1, variantId: extra },
      ]);
      await db
        .update(productVariants)
        .set({ status: 'archived' })
        .where(eq(productVariants.id, extra));
      expect(await refusal(confirmOrder(db, request(orderId)))).toEqual({
        kind: 'validation_failed',
        fields: { 'lines.1.variantId': 'This product variant is no longer available.' },
      });
      expect(await orderState(orderId)).toEqual({ status: 'new', version: 1 });
      expect(await level(tenant.variantId)).toMatchObject({ reserved: 0, version: 1 });
      expect(await level(extra)).toMatchObject({ reserved: 0, version: 1 });
      expect(await movements()).toHaveLength(0);
    });

    it('refuses and reserves nothing when the product of a variant was archived', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 1 }]);
      await db
        .update(products)
        .set({ status: 'archived' })
        .where(eq(products.id, tenant.productId));
      expect((await refusal(confirmOrder(db, request(orderId)))).kind).toBe('validation_failed');
      expect(await orderState(orderId)).toEqual({ status: 'new', version: 1 });
      expect(await movements()).toHaveLength(0);
    });

    it('waits for an in-flight product archive and then refuses, reserving nothing', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 2 }]);
      const archive = holdTransaction(async (tx) => {
        await tx
          .update(products)
          .set({ status: 'archived' })
          .where(eq(products.id, tenant.productId));
      });
      try {
        await archive.ready;
        const pending = refusal(confirmOrder(db, request(orderId)));
        await waitForBlockedSessions(1);
        archive.release();
        await archive.finished;
        expect(await pending).toEqual({
          kind: 'validation_failed',
          fields: { 'lines.0.variantId': 'This product variant is no longer available.' },
        });
      } finally {
        archive.release();
        await archive.finished.catch(() => undefined);
      }
      expect(await orderState(orderId)).toEqual({ status: 'new', version: 1 });
      expect(await level(tenant.variantId)).toMatchObject({ reserved: 0, version: 1 });
      expect(await movements()).toHaveLength(0);
    });

    it('holds a concurrent product archive back until the confirmation commits, so confirm is linearised first', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 2 }]);
      const holder = holdTransaction(async (tx) => {
        await tx
          .select({ id: productVariants.id })
          .from(productVariants)
          .where(eq(productVariants.id, tenant.variantId))
          .for('update');
      });
      let archiveDone = false;
      let confirming: ReturnType<typeof confirmOrder> | undefined;
      let archiving: Promise<void> | undefined;
      try {
        await holder.ready;
        confirming = confirmOrder(db, request(orderId));
        await waitForBlockedSessions(1);
        archiving = db
          .update(products)
          .set({ status: 'archived' })
          .where(eq(products.id, tenant.productId))
          .then(() => {
            archiveDone = true;
          });
        await waitForBlockedSessions(2);
        expect(archiveDone).toBe(false);
      } finally {
        holder.release();
        await holder.finished.catch(() => undefined);
      }
      const result = await confirming!;
      await archiving!;
      expect(result.replayed).toBe(false);
      expect(await orderState(orderId)).toEqual({ status: 'confirmed', version: 2 });
      expect(await level(tenant.variantId)).toMatchObject({ reserved: 2 });
      expect(await movements()).toHaveLength(1);
      const [product] = await db
        .select({ status: products.status })
        .from(products)
        .where(eq(products.id, tenant.productId));
      expect(product!.status).toBe('archived');
    });

    it('replays an already confirmed order after its variant is archived, without reserving again', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 2 }]);
      await confirmOrder(db, request(orderId));
      await db
        .update(productVariants)
        .set({ status: 'archived' })
        .where(eq(productVariants.id, tenant.variantId));
      const replay = await confirmOrder(db, request(orderId));
      expect(replay.replayed).toBe(true);
      expect(await level(tenant.variantId)).toMatchObject({ reserved: 2 });
      expect(await movements()).toHaveLength(1);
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

    /** Asserts a refused actor changed nothing: the order is untouched and no stock or ledger row moved. */
    async function expectNothingChanged(orderId: string, status: 'new' | 'confirmed') {
      expect((await orderState(orderId)).status).toBe(status);
      expect(await level(tenant.variantId)).toMatchObject({ reserved: status === 'new' ? 0 : 2 });
      expect(await movements()).toHaveLength(status === 'new' ? 0 : 1);
    }

    it('refuses a member removed after the request was authorised, and changes nothing', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 2 }]);
      await removeMember(tenant.memberId);
      expect((await refusal(confirmOrder(db, request(orderId)))).kind).toBe('forbidden');
      await expectNothingChanged(orderId, 'new');
      expect(await level(tenant.variantId)).toMatchObject({ version: 1 });
    });

    it('refuses a replay by a removed member, before reading the order', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 2 }]);
      await confirmOrder(db, request(orderId));
      await removeMember(tenant.memberId);
      expect((await refusal(confirmOrder(db, request(orderId)))).kind).toBe('forbidden');
      await expectNothingChanged(orderId, 'confirmed');
    });

    it('answers a removed member with forbidden even for an order that does not exist', async () => {
      await removeMember(tenant.memberId);
      expect((await refusal(confirmOrder(db, request(randomUUID())))).kind).toBe('forbidden');
    });

    it('refuses an actor id that belongs to another workspace, and one paired with another workspace id', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 2 }]);
      expect(
        (await refusal(confirmOrder(db, request(orderId, { memberId: other.memberId })))).kind
      ).toBe('forbidden');
      expect(
        (
          await refusal(
            confirmOrder(db, request(orderId, { workspaceId: other.workspaceId }, tenant))
          )
        ).kind
      ).toBe('forbidden');
      await expectNothingChanged(orderId, 'new');
    });

    it('refuses malformed actor ids without a database error', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 2 }]);
      expect(
        (await refusal(confirmOrder(db, request(orderId, { memberId: 'not-a-uuid' })))).kind
      ).toBe('forbidden');
      expect(
        (await refusal(confirmOrder(db, request(orderId, { workspaceId: 'not-a-uuid' })))).kind
      ).toBe('forbidden');
      await expectNothingChanged(orderId, 'new');
    });

    it('refuses when the workspace is no longer active', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 2 }]);
      await db
        .update(workspaces)
        .set({ status: 'deleting' })
        .where(eq(workspaces.id, tenant.workspaceId));
      expect((await refusal(confirmOrder(db, request(orderId)))).kind).toBe('forbidden');
      await expectNothingChanged(orderId, 'new');
    });

    it('still treats another workspace’s order as not-found for a valid member', async () => {
      const foreignOrderId = await placeOrder(other, [{ quantity: 1 }]);
      expect((await refusal(confirmOrder(db, request(foreignOrderId)))).kind).toBe('not_found');
      expect((await level(other.variantId)).reserved).toBe(0);
    });

    it('lets an authorised member replay after a different member is removed', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 2 }]);
      await confirmOrder(db, request(orderId));
      await removeMember(other.memberId);
      const replay = await confirmOrder(db, request(orderId));
      expect(replay.replayed).toBe(true);
      await expectNothingChanged(orderId, 'confirmed');
    });

    it('waits for an in-flight member removal and then refuses, changing nothing', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 2 }]);
      const removal = holdTransaction(async (tx) => {
        await tx
          .update(workspaceMembers)
          .set({ removedAt: new Date() })
          .where(eq(workspaceMembers.id, tenant.memberId));
      });
      try {
        await removal.ready;
        const pending = refusal(confirmOrder(db, request(orderId)));
        await waitForBlockedSessions(1);
        removal.release();
        await removal.finished;
        expect((await pending).kind).toBe('forbidden');
      } finally {
        removal.release();
        await removal.finished.catch(() => undefined);
      }
      await expectNothingChanged(orderId, 'new');
    });

    it('holds a concurrent member removal back until the confirmation commits', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 2 }]);
      const holder = holdTransaction(async (tx) => {
        await tx
          .select({ id: productVariants.id })
          .from(productVariants)
          .where(eq(productVariants.id, tenant.variantId))
          .for('update');
      });
      let removalDone = false;
      let confirming: ReturnType<typeof confirmOrder> | undefined;
      let removing: Promise<void> | undefined;
      try {
        await holder.ready;
        confirming = confirmOrder(db, request(orderId));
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
      expect((await confirming!).replayed).toBe(false);
      await removing!;
      await expectNothingChanged(orderId, 'confirmed');
      expect((await refusal(confirmOrder(db, request(orderId)))).kind).toBe('forbidden');
    });
  });

  describe('ledger and schema guards', () => {
    it('keeps reservation rows immutable', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 1 }]);
      await confirmOrder(db, request(orderId));
      await expect(db.update(stockMovements).set({ quantity: 2 })).rejects.toThrow();
      await expect(db.delete(stockMovements)).rejects.toThrow();
    });

    it('cannot reserve a line twice even if the service guard were bypassed', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 1 }]);
      await confirmOrder(db, request(orderId));
      const [row] = await movements();
      await expect(
        db.insert(stockMovements).values({
          workspaceId: tenant.workspaceId,
          variantId: tenant.variantId,
          orderItemId: row!.orderItemId,
          kind: 'reserve',
          quantity: 1,
        })
      ).rejects.toThrow();
    });
  });

  describe('POST /api/workspaces/:workspaceId/orders/:orderId/confirm', () => {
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
      `/api/workspaces/${owner.workspaceId}/orders/${orderId}/confirm`;

    it('confirms over HTTP, replays with the same answer, and exposes no internal fields', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 2 }]);
      const app = appFor(tenant);
      const first = await app.request(path(tenant, orderId), { method: 'POST' });
      const second = await app.request(path(tenant, orderId), { method: 'POST' });
      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      const body = await first.json();
      expect(body).toEqual(await second.json());
      expect(body.order.status).toBe('confirmed');
      for (const secret of ['idempotencyKey', 'requestHash', 'workspaceId', 'internalNote']) {
        expect(body.order).not.toHaveProperty(secret);
      }
      expect(await movements()).toHaveLength(1);
    });

    it('gives a cross-workspace order, a missing order and a malformed id one identical 404', async () => {
      const foreignOrder = await placeOrder(other, [{ quantity: 1 }]);
      const app = appFor(tenant);
      const crossTenant = await app.request(path(tenant, foreignOrder), { method: 'POST' });
      const missing = await app.request(path(tenant, randomUUID()), { method: 'POST' });
      const malformed = await app.request(path(tenant, 'not-a-uuid'), { method: 'POST' });
      expect(crossTenant.status).toBe(404);
      const body = await crossTenant.json();
      expect(await missing.json()).toEqual(body);
      expect(await malformed.json()).toEqual(body);
      expect(await movements()).toHaveLength(0);
    });

    it('answers 404 to a non-member of the workspace and changes nothing', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 1 }]);
      const response = await appFor(other).request(path(tenant, orderId), { method: 'POST' });
      expect(response.status).toBe(404);
      expect((await orderState(orderId)).status).toBe('new');
    });

    it('answers 503 and changes nothing while the global order-write gate is off', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 2 }]);
      const response = await appFor(tenant, false).request(path(tenant, orderId), {
        method: 'POST',
      });
      expect(response.status).toBe(503);
      expect((await response.json()).error.code).toBe('service_unavailable');
      expect(await orderState(orderId)).toEqual({ status: 'new', version: 1 });
      expect(await level(tenant.variantId)).toMatchObject({ onHand: 10, reserved: 0, version: 1 });
      expect(await movements()).toHaveLength(0);
    });

    it('keeps the gate closed for a replay of an already confirmed order', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 2 }]);
      await confirmOrder(db, request(orderId));
      const response = await appFor(tenant, false).request(path(tenant, orderId), {
        method: 'POST',
      });
      expect(response.status).toBe(503);
      expect(await movements()).toHaveLength(1);
    });

    it('answers 422 naming the line when its variant was archived after the order was placed', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 1 }]);
      await db
        .update(productVariants)
        .set({ status: 'archived' })
        .where(eq(productVariants.id, tenant.variantId));
      const response = await appFor(tenant).request(path(tenant, orderId), { method: 'POST' });
      expect(response.status).toBe(422);
      expect((await response.json()).error.fields).toEqual({
        'lines.0.variantId': 'This product variant is no longer available.',
      });
      expect((await orderState(orderId)).status).toBe('new');
    });

    it('answers 422 with the field when stock is short', async () => {
      const orderId = await placeOrder(tenant, [{ quantity: 50 }]);
      const response = await appFor(tenant).request(path(tenant, orderId), { method: 'POST' });
      expect(response.status).toBe(422);
      expect((await response.json()).error.fields).toEqual({
        'lines.0.quantity': 'Not enough stock is available.',
      });
    });
  });
});
