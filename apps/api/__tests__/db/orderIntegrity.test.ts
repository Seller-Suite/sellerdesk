import { randomUUID } from 'node:crypto';

import { derivePaymentStatus } from '@repo/contracts';
import {
  type Database,
  orderItems,
  orderPaymentEntries,
  orders,
  productVariants,
  stockMovements,
  users,
  workspaceMembers,
} from '@repo/database';
import { eq, sql } from 'drizzle-orm';

import {
  addPaymentEntry,
  buildOrder,
  createOrder,
  fakeRequestHash,
  orderTenant,
  type OrderTenant,
} from '../utils/orderFixtures';
import { PG_ERROR_CODES, rejectedPg } from '../utils/pgError';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

const { UNIQUE_VIOLATION, CHECK_VIOLATION, FOREIGN_KEY_VIOLATION, NOT_NULL_VIOLATION } =
  PG_ERROR_CODES;

const ZERO_PRICE_LINE = [{ quantity: 1, unitPriceMinor: 0 }];

describe('order foundation integrity guards (real Postgres)', () => {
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

  /** Reads one order row back. */
  async function readOrder(orderId: string) {
    const [row] = await db.select().from(orders).where(eq(orders.id, orderId));
    return row!;
  }

  /** Counts the ledger rows of one order. */
  async function countEntries(orderId: string) {
    const rows = await db
      .select()
      .from(orderPaymentEntries)
      .where(eq(orderPaymentEntries.orderId, orderId));
    return rows.length;
  }

  /** Inserts an order and its lines in one transaction, letting a test override stored order columns. */
  async function placeOrderWith(
    t: OrderTenant,
    overrides: Partial<ReturnType<typeof buildOrder>['order']>,
    lines?: Parameters<typeof buildOrder>[1]
  ) {
    const built = buildOrder(t, lines);
    return db.transaction(async (tx) => {
      const rows = await tx.execute<{ allocate_order_sequence: number }>(
        sql`select allocate_order_sequence(${t.workspaceId}::uuid)`
      );
      const [order] = await tx
        .insert(orders)
        .values({
          ...built.order,
          ...overrides,
          orderSequence: rows[0]!.allocate_order_sequence,
        })
        .returning();
      await tx.insert(orderItems).values(built.items(order!.id));
      return order!;
    });
  }

  /** Values for one ledger entry; tests override the id, key, kind or amount. */
  function entryValues(
    t: OrderTenant,
    orderId: string,
    overrides: Partial<typeof orderPaymentEntries.$inferInsert> = {}
  ) {
    return {
      workspaceId: t.workspaceId,
      orderId,
      kind: 'payment' as const,
      amountMinor: 100,
      method: 'upi' as const,
      recordedByMemberId: t.memberId,
      idempotencyKey: 'k-' + randomUUID(),
      requestHash: fakeRequestHash(),
      ...overrides,
    };
  }

  describe('payment status is derived from the ledger (finding 1)', () => {
    it('stores a zero-total order as paid, as the contract derives it, and refuses any other initial status', async () => {
      expect(derivePaymentStatus(0, [])).toBe('paid');
      const { order } = await createOrder(db, tenant, ZERO_PRICE_LINE);
      expect(order.totalMinor).toBe(0);
      expect(order.paymentStatus).toBe('paid');

      await expect(
        rejectedPg(placeOrderWith(tenant, { paymentStatus: 'unpaid' }, ZERO_PRICE_LINE))
      ).resolves.toEqual({ code: CHECK_VIOLATION, constraint: 'orders_payment_status_ledger' });
    });

    it('has no payment_status default, so an insert that omits it fails immediately', async () => {
      const built = buildOrder(tenant);
      const { paymentStatus: omitted, ...withoutStatus } = built.order;
      expect(omitted).toBe('unpaid');
      await expect(
        rejectedPg(
          db.insert(orders).values({ ...withoutStatus, orderSequence: 1 } as typeof built.order & {
            orderSequence: number;
          })
        )
      ).resolves.toMatchObject({ code: NOT_NULL_VIOLATION });
    });

    it('rejects an insert whose status differs from the empty ledger', async () => {
      for (const paymentStatus of ['paid', 'partially_paid', 'refunded'] as const) {
        await expect(rejectedPg(placeOrderWith(tenant, { paymentStatus }))).resolves.toEqual({
          code: CHECK_VIOLATION,
          constraint: 'orders_payment_status_ledger',
        });
      }
      expect(await db.select().from(orders)).toHaveLength(0);
    });

    it('rejects a payment or refund on a zero-total order and leaves it paid', async () => {
      const { order } = await createOrder(db, tenant, ZERO_PRICE_LINE);
      await expect(
        rejectedPg(addPaymentEntry(db, tenant, order.id, 'payment', 1))
      ).resolves.toEqual({
        code: CHECK_VIOLATION,
        constraint: 'order_payment_entries_overpayment',
      });
      await expect(rejectedPg(addPaymentEntry(db, tenant, order.id, 'refund', 1))).resolves.toEqual(
        {
          code: CHECK_VIOLATION,
          constraint: 'order_payment_entries_refund_exceeds_paid',
        }
      );
      expect((await readOrder(order.id)).paymentStatus).toBe('paid');
    });

    it('rejects a direct update to a status the ledger does not imply, but accepts the implied one', async () => {
      const { order } = await createOrder(db, tenant);
      for (const paymentStatus of ['paid', 'partially_paid', 'refunded'] as const) {
        await expect(
          rejectedPg(db.update(orders).set({ paymentStatus }).where(eq(orders.id, order.id)))
        ).resolves.toEqual({ code: CHECK_VIOLATION, constraint: 'orders_payment_status_ledger' });
      }
      expect((await readOrder(order.id)).paymentStatus).toBe('unpaid');

      await db.update(orders).set({ paymentStatus: 'unpaid' }).where(eq(orders.id, order.id));
      await addPaymentEntry(db, tenant, order.id, 'payment', order.totalMinor);
      expect((await readOrder(order.id)).paymentStatus).toBe('paid');
      await expect(
        rejectedPg(
          db.update(orders).set({ paymentStatus: 'unpaid' }).where(eq(orders.id, order.id))
        )
      ).resolves.toEqual({ code: CHECK_VIOLATION, constraint: 'orders_payment_status_ledger' });
      await db.update(orders).set({ paymentStatus: 'paid' }).where(eq(orders.id, order.id));
    });

    it('checks the final state at commit: a temporary mismatch is allowed, an overridden ledger update is not', async () => {
      const { order } = await createOrder(db, tenant);
      await db.transaction(async (tx) => {
        await tx.update(orders).set({ paymentStatus: 'paid' }).where(eq(orders.id, order.id));
        await tx.update(orders).set({ paymentStatus: 'unpaid' }).where(eq(orders.id, order.id));
      });

      await expect(
        rejectedPg(
          db.transaction(async (tx) => {
            await tx.insert(orderPaymentEntries).values(entryValues(tenant, order.id));
            await tx.update(orders).set({ paymentStatus: 'paid' }).where(eq(orders.id, order.id));
          })
        )
      ).resolves.toEqual({ code: CHECK_VIOLATION, constraint: 'orders_payment_status_ledger' });
      expect(await countEntries(order.id)).toBe(0);
      expect((await readOrder(order.id)).paymentStatus).toBe('unpaid');
    });

    it('lets the ledger trigger move the status through every state the contract derives', async () => {
      const { order } = await createOrder(db, tenant);
      const total = order.totalMinor;
      const steps: { kind: 'payment' | 'refund'; amountMinor: number }[] = [];
      const plan = [
        { kind: 'payment' as const, amountMinor: 1 },
        { kind: 'payment' as const, amountMinor: total - 1 },
        { kind: 'refund' as const, amountMinor: total },
        { kind: 'payment' as const, amountMinor: total },
      ];
      for (const step of plan) {
        await addPaymentEntry(db, tenant, order.id, step.kind, step.amountMinor);
        steps.push(step);
        expect((await readOrder(order.id)).paymentStatus).toBe(derivePaymentStatus(total, steps));
      }
    });
  });

  describe('ignored or duplicate ledger inserts never change an order (finding 2)', () => {
    it('leaves a second order untouched when an entry with an existing id is skipped by ON CONFLICT', async () => {
      const first = await createOrder(db, tenant);
      const second = await createOrder(db, tenant);
      const entryId = randomUUID();
      await db
        .insert(orderPaymentEntries)
        .values(entryValues(tenant, first.order.id, { id: entryId, amountMinor: 500 }));
      const before = await readOrder(second.order.id);

      const inserted = await db
        .insert(orderPaymentEntries)
        .values(
          entryValues(tenant, second.order.id, {
            id: entryId,
            amountMinor: second.order.totalMinor,
          })
        )
        .onConflictDoNothing()
        .returning({ id: orderPaymentEntries.id });

      expect(inserted).toHaveLength(0);
      const after = await readOrder(second.order.id);
      expect(after.paymentStatus).toBe('unpaid');
      expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
      expect(await countEntries(second.order.id)).toBe(0);
      expect((await readOrder(first.order.id)).paymentStatus).toBe('partially_paid');
    });

    it('leaves an order untouched when an entry with an existing idempotency key is skipped', async () => {
      const first = await createOrder(db, tenant);
      const second = await createOrder(db, tenant);
      const key = 'shared-key-' + randomUUID();
      await db
        .insert(orderPaymentEntries)
        .values(entryValues(tenant, first.order.id, { idempotencyKey: key, amountMinor: 500 }));

      const inserted = await db
        .insert(orderPaymentEntries)
        .values(
          entryValues(tenant, second.order.id, {
            idempotencyKey: key,
            amountMinor: second.order.totalMinor,
          })
        )
        .onConflictDoNothing()
        .returning({ id: orderPaymentEntries.id });

      expect(inserted).toHaveLength(0);
      expect((await readOrder(second.order.id)).paymentStatus).toBe('unpaid');
      expect(await countEntries(second.order.id)).toBe(0);
    });

    it('does not apply a skipped entry in another workspace either, and a skipped over-limit retry raises nothing', async () => {
      const mine = await createOrder(db, tenant);
      const theirs = await createOrder(db, other);
      const entryId = randomUUID();
      await db
        .insert(orderPaymentEntries)
        .values(entryValues(tenant, mine.order.id, { id: entryId, amountMinor: 500 }));

      const crossWorkspace = await db
        .insert(orderPaymentEntries)
        .values(
          entryValues(other, theirs.order.id, { id: entryId, amountMinor: theirs.order.totalMinor })
        )
        .onConflictDoNothing()
        .returning({ id: orderPaymentEntries.id });
      expect(crossWorkspace).toHaveLength(0);
      expect((await readOrder(theirs.order.id)).paymentStatus).toBe('unpaid');

      const overLimitRetry = await db
        .insert(orderPaymentEntries)
        .values(
          entryValues(tenant, mine.order.id, {
            id: entryId,
            amountMinor: mine.order.totalMinor + 1,
          })
        )
        .onConflictDoNothing()
        .returning({ id: orderPaymentEntries.id });
      expect(overLimitRetry).toHaveLength(0);
      expect(await countEntries(mine.order.id)).toBe(1);
    });

    it('reports a plain duplicate id or key as a unique violation, not as an overpayment', async () => {
      const { order } = await createOrder(db, tenant);
      const entryId = randomUUID();
      const key = 'dup-key-' + randomUUID();
      await db.insert(orderPaymentEntries).values(
        entryValues(tenant, order.id, {
          id: entryId,
          idempotencyKey: key,
          amountMinor: order.totalMinor,
        })
      );
      await expect(
        rejectedPg(
          db
            .insert(orderPaymentEntries)
            .values(entryValues(tenant, order.id, { id: entryId, amountMinor: order.totalMinor }))
        )
      ).resolves.toEqual({ code: UNIQUE_VIOLATION, constraint: 'order_payment_entries_pkey' });
      await expect(
        rejectedPg(
          db
            .insert(orderPaymentEntries)
            .values(
              entryValues(tenant, order.id, { idempotencyKey: key, amountMinor: order.totalMinor })
            )
        )
      ).resolves.toEqual({ code: UNIQUE_VIOLATION, constraint: 'order_payment_entries_key_0' });
      expect(await countEntries(order.id)).toBe(1);
      expect((await readOrder(order.id)).paymentStatus).toBe('paid');
    });

    it('applies an entry that ON CONFLICT DO NOTHING actually stores', async () => {
      const { order } = await createOrder(db, tenant);
      const inserted = await db
        .insert(orderPaymentEntries)
        .values(entryValues(tenant, order.id, { amountMinor: order.totalMinor }))
        .onConflictDoNothing()
        .returning({ id: orderPaymentEntries.id });
      expect(inserted).toHaveLength(1);
      expect((await readOrder(order.id)).paymentStatus).toBe('paid');
    });

    it('rejects a multi-row insert whose rows together exceed the order total', async () => {
      const { order } = await createOrder(db, tenant);
      await expect(
        rejectedPg(
          db
            .insert(orderPaymentEntries)
            .values([
              entryValues(tenant, order.id, { amountMinor: order.totalMinor }),
              entryValues(tenant, order.id, { amountMinor: 1 }),
            ])
        )
      ).resolves.toMatchObject({ code: CHECK_VIOLATION });
      expect(await countEntries(order.id)).toBe(0);
      expect((await readOrder(order.id)).paymentStatus).toBe('unpaid');
    });
  });

  describe('concurrent payments and refunds (finding 2)', () => {
    it('lets only as many refunds through as the paid amount covers', async () => {
      const { order } = await createOrder(db, tenant);
      const total = order.totalMinor;
      await addPaymentEntry(db, tenant, order.id, 'payment', total);
      const half = total / 2;
      expect(Number.isInteger(half)).toBe(true);
      const results = await Promise.allSettled(
        Array.from({ length: 4 }, () => addPaymentEntry(db, tenant, order.id, 'refund', half))
      );
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(2);
      for (const result of results) {
        if (result.status === 'rejected') {
          await expect(rejectedPg(Promise.reject(result.reason))).resolves.toEqual({
            code: CHECK_VIOLATION,
            constraint: 'order_payment_entries_refund_exceeds_paid',
          });
        }
      }
      expect((await readOrder(order.id)).paymentStatus).toBe('refunded');
    });

    it('keeps the net paid within 0 to the total and the status equal to the ledger under mixed concurrency', async () => {
      const { order } = await createOrder(db, tenant);
      const total = order.totalMinor;
      await addPaymentEntry(db, tenant, order.id, 'payment', total - 100);
      const attempts = [
        ...Array.from({ length: 6 }, () => ({ kind: 'payment' as const, amountMinor: 100 })),
        ...Array.from({ length: 6 }, () => ({ kind: 'refund' as const, amountMinor: total / 3 })),
      ];
      const results = await Promise.allSettled(
        attempts.map((attempt) =>
          addPaymentEntry(db, tenant, order.id, attempt.kind, attempt.amountMinor)
        )
      );
      for (const result of results) {
        if (result.status === 'rejected') {
          const failure = await rejectedPg(Promise.reject(result.reason));
          expect(failure.code).toBe(CHECK_VIOLATION);
          expect([
            'order_payment_entries_overpayment',
            'order_payment_entries_refund_exceeds_paid',
          ]).toContain(failure.constraint);
        }
      }
      const entries = await db
        .select()
        .from(orderPaymentEntries)
        .where(eq(orderPaymentEntries.orderId, order.id));
      let paid = 0;
      let refunded = 0;
      for (const entry of entries) {
        if (entry.kind === 'payment') paid += entry.amountMinor;
        else refunded += entry.amountMinor;
      }
      expect(paid - refunded).toBeGreaterThanOrEqual(0);
      expect(paid - refunded).toBeLessThanOrEqual(total);
      expect((await readOrder(order.id)).paymentStatus).toBe(derivePaymentStatus(total, entries));
    });
  });

  describe('stock movements name their line’s own variant (finding 3)', () => {
    it('refuses a line movement whose variant is not the line’s variant, even inside one workspace', async () => {
      const { items } = await createOrder(db, tenant);
      const [otherVariant] = await db
        .insert(productVariants)
        .values({
          workspaceId: tenant.workspaceId,
          productId: tenant.productId,
          sku: 'OTHER-' + randomUUID().slice(0, 8),
          salePriceMinor: 100,
          onHand: 5,
        })
        .returning();
      await expect(
        rejectedPg(
          db.insert(stockMovements).values({
            workspaceId: tenant.workspaceId,
            variantId: otherVariant!.id,
            orderItemId: items[0]!.id,
            kind: 'reserve',
            quantity: 1,
          })
        )
      ).resolves.toEqual({
        code: FOREIGN_KEY_VIOLATION,
        constraint: 'stock_movements_order_item_variant_id_fk',
      });
      await db.insert(stockMovements).values({
        workspaceId: tenant.workspaceId,
        variantId: tenant.variantId,
        orderItemId: items[0]!.id,
        kind: 'reserve',
        quantity: 1,
      });
      await db.insert(stockMovements).values({
        workspaceId: tenant.workspaceId,
        variantId: otherVariant!.id,
        kind: 'adjustment',
        quantity: 2,
        reason: 'recount',
      });
    });
  });

  describe('stock adjustment reasons (finding 4)', () => {
    it('requires a non-blank reason on an adjustment and none on any other movement', async () => {
      const { items } = await createOrder(db, tenant);
      const adjustment = {
        workspaceId: tenant.workspaceId,
        variantId: tenant.variantId,
        kind: 'adjustment' as const,
        quantity: 1,
      };
      const lineMovement = {
        workspaceId: tenant.workspaceId,
        variantId: tenant.variantId,
        orderItemId: items[0]!.id,
        kind: 'reserve' as const,
        quantity: 1,
      };
      const cases = [
        { values: adjustment, constraint: 'stock_movements_rule_2' },
        { values: { ...adjustment, reason: null }, constraint: 'stock_movements_rule_2' },
        {
          values: { ...lineMovement, reason: 'not allowed' },
          constraint: 'stock_movements_rule_2',
        },
        { values: { ...adjustment, reason: '' }, constraint: 'stock_movements_rule_3' },
        { values: { ...adjustment, reason: '   ' }, constraint: 'stock_movements_rule_3' },
        { values: { ...adjustment, reason: '\t\n ' }, constraint: 'stock_movements_rule_3' },
        {
          values: { ...adjustment, reason: 'x'.repeat(201) },
          constraint: 'stock_movements_rule_3',
        },
      ];
      for (const { values, constraint } of cases) {
        await expect(rejectedPg(db.insert(stockMovements).values(values))).resolves.toEqual({
          code: CHECK_VIOLATION,
          constraint,
        });
      }
      await db.insert(stockMovements).values({ ...adjustment, reason: 'x'.repeat(200) });
      await db.insert(stockMovements).values({ ...adjustment, reason: ' damaged ' });
      await db.insert(stockMovements).values(lineMovement);
    });
  });

  describe('the initial line assembly is sealed (finding 5)', () => {
    it('refuses a zero-value line added to a committed order, alone or concurrently', async () => {
      const { order } = await createOrder(db, tenant);
      const zeroLine = buildOrder(tenant, ZERO_PRICE_LINE).items(order.id)[0]!;
      await expect(
        rejectedPg(db.insert(orderItems).values({ ...zeroLine, position: 2 }))
      ).resolves.toEqual({ code: CHECK_VIOLATION, constraint: 'orders_item_totals' });

      const results = await Promise.allSettled([
        db.insert(orderItems).values({ ...zeroLine, position: 3 }),
        db.insert(orderItems).values({ ...zeroLine, position: 4 }),
      ]);
      expect(results.every((result) => result.status === 'rejected')).toBe(true);
      const lines = await db.select().from(orderItems).where(eq(orderItems.orderId, order.id));
      expect(lines).toHaveLength(1);
    });

    it('requires the lines inserted at creation to equal the declared line count', async () => {
      const built = buildOrder(tenant, [{ quantity: 1 }, { quantity: 1 }]);
      /** Inserts the order with a declared count and the first `lines` lines. */
      const place = (lineCount: number, lines: number) =>
        db.transaction(async (tx) => {
          const [order] = await tx
            .insert(orders)
            .values({ ...built.order, lineCount, orderSequence: 1 })
            .returning();
          await tx.insert(orderItems).values(built.items(order!.id).slice(0, lines));
        });
      await expect(rejectedPg(place(2, 1))).resolves.toEqual({
        code: CHECK_VIOLATION,
        constraint: 'orders_item_totals',
      });
      await expect(rejectedPg(place(1, 2))).resolves.toEqual({
        code: CHECK_VIOLATION,
        constraint: 'orders_item_totals',
      });
      await expect(rejectedPg(place(0, 2))).resolves.toEqual({
        code: CHECK_VIOLATION,
        constraint: 'orders_rule_11',
      });
      await expect(rejectedPg(place(101, 2))).resolves.toEqual({
        code: CHECK_VIOLATION,
        constraint: 'orders_rule_11',
      });
      expect(await db.select().from(orders)).toHaveLength(0);
      await place(2, 2);
      expect(await db.select().from(orders)).toHaveLength(1);
    });

    it('freezes the line count with the rest of the order snapshot', async () => {
      const { order } = await createOrder(db, tenant);
      await expect(
        rejectedPg(db.update(orders).set({ lineCount: 2 }).where(eq(orders.id, order.id)))
      ).resolves.toMatchObject({ code: PG_ERROR_CODES.RESTRICT_VIOLATION });
    });
  });

  describe('actor attribution survives member removal (finding 6)', () => {
    it('has no foreign key from any order table to users', async () => {
      const rows = await db.execute<{ conrelid: string; conname: string }>(sql`
        select conrelid::regclass::text as conrelid, conname
        from pg_constraint
        where contype = 'f' and confrelid = 'public.users'::regclass
          and conrelid::regclass::text in
            ('products','product_variants','order_counters','orders','order_items','stock_movements','order_payment_entries')`);
      expect(rows).toEqual([]);
    });

    it('ties the creator and the recorder to a membership of the same workspace', async () => {
      const built = buildOrder(tenant);
      await expect(
        rejectedPg(
          db
            .insert(orders)
            .values({ ...built.order, orderSequence: 1, createdByMemberId: other.memberId })
        )
      ).resolves.toEqual({
        code: FOREIGN_KEY_VIOLATION,
        constraint: 'orders_created_by_member_id_fk',
      });
      const { order } = await createOrder(db, tenant);
      await expect(
        rejectedPg(
          db
            .insert(orderPaymentEntries)
            .values(entryValues(tenant, order.id, { recordedByMemberId: other.memberId }))
        )
      ).resolves.toEqual({
        code: FOREIGN_KEY_VIOLATION,
        constraint: 'order_payment_entries_recorded_by_member_id_fk',
      });
    });

    it('keeps the order and ledger attributed to a removed member whose user account is then deleted', async () => {
      const { order } = await createOrder(db, tenant);
      await addPaymentEntry(db, tenant, order.id, 'payment', 500);
      const [member] = await db
        .select()
        .from(workspaceMembers)
        .where(eq(workspaceMembers.id, tenant.memberId));

      await db
        .update(workspaceMembers)
        .set({ removedAt: new Date(), userId: null })
        .where(eq(workspaceMembers.id, tenant.memberId));
      await db.delete(users).where(eq(users.id, member!.userId!));

      expect((await readOrder(order.id)).createdByMemberId).toBe(tenant.memberId);
      const [entry] = await db
        .select()
        .from(orderPaymentEntries)
        .where(eq(orderPaymentEntries.orderId, order.id));
      expect(entry?.recordedByMemberId).toBe(tenant.memberId);
      const [retained] = await db
        .select()
        .from(workspaceMembers)
        .where(eq(workspaceMembers.id, tenant.memberId));
      expect(retained).toMatchObject({ displayName: member!.displayName, userId: null });
    });
  });
});
