import { randomUUID } from 'node:crypto';

import { derivePaymentStatus, type LedgerAmount } from '@repo/contracts';
import {
  type Database,
  orderCounters,
  orderItems,
  orderPaymentEntries,
  orders,
  productVariants,
  products,
  stockMovements,
} from '@repo/database';
import { and, eq, sql } from 'drizzle-orm';

import {
  addPaymentEntry,
  buildOrder,
  createOrder,
  fakeRequestHash,
  orderTenant,
  type OrderTenant,
} from '../utils/orderFixtures';
import { PG_ERROR_CODES, rejectedPgCode } from '../utils/pgError';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

const NUMERIC_VALUE_OUT_OF_RANGE = '22003';
const { UNIQUE_VIOLATION, CHECK_VIOLATION, FOREIGN_KEY_VIOLATION, RESTRICT_VIOLATION } =
  PG_ERROR_CODES;

describe('order foundation schema (real Postgres)', () => {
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

  /** Reads one variant row back. */
  async function readVariant(variantId: string) {
    const [row] = await db.select().from(productVariants).where(eq(productVariants.id, variantId));
    return row!;
  }

  describe('tenant isolation', () => {
    it('refuses an order that names another workspace’s customer or conversation', async () => {
      const built = buildOrder(tenant);
      await expect(
        rejectedPgCode(
          db
            .insert(orders)
            .values({ ...built.order, orderSequence: 1, customerId: other.customerId })
        )
      ).resolves.toBe(FOREIGN_KEY_VIOLATION);
    });

    it('refuses a line, variant, product, movement and ledger entry that cross workspaces', async () => {
      const { order } = await createOrder(db, tenant);
      const built = buildOrder(tenant);
      const line = built.items(order.id)[0]!;
      await expect(
        rejectedPgCode(
          db.insert(orderItems).values({ ...line, position: 9, variantId: other.variantId })
        )
      ).resolves.toBe(FOREIGN_KEY_VIOLATION);
      await expect(
        rejectedPgCode(
          db.insert(orderItems).values({ ...line, position: 9, workspaceId: other.workspaceId })
        )
      ).resolves.toBe(FOREIGN_KEY_VIOLATION);
      await expect(
        rejectedPgCode(
          db.insert(productVariants).values({
            workspaceId: tenant.workspaceId,
            productId: other.productId,
            salePriceMinor: 1,
          })
        )
      ).resolves.toBe(FOREIGN_KEY_VIOLATION);
      await expect(
        rejectedPgCode(
          db.insert(stockMovements).values({
            workspaceId: tenant.workspaceId,
            variantId: other.variantId,
            kind: 'adjustment',
            quantity: 1,
            reason: 'count',
          })
        )
      ).resolves.toBe(FOREIGN_KEY_VIOLATION);
      await expect(
        rejectedPgCode(addPaymentEntry(db, other, order.id, 'payment', 100))
      ).resolves.toBe(FOREIGN_KEY_VIOLATION);
      await expect(
        rejectedPgCode(
          db.insert(stockMovements).values({
            workspaceId: other.workspaceId,
            variantId: other.variantId,
            orderItemId: (await createOrder(db, tenant)).items[0]!.id,
            kind: 'reserve',
            quantity: 1,
          })
        )
      ).resolves.toBe(FOREIGN_KEY_VIOLATION);
    });

    it('keeps SKUs, idempotency keys and order sequences unique only within a workspace', async () => {
      const sku = 'SHARED-SKU';
      const values = (workspaceId: string, productId: string) => ({
        workspaceId,
        productId,
        sku,
        salePriceMinor: 100,
      });
      await db.insert(productVariants).values(values(tenant.workspaceId, tenant.productId));
      await db.insert(productVariants).values(values(other.workspaceId, other.productId));
      await expect(
        rejectedPgCode(
          db.insert(productVariants).values(values(tenant.workspaceId, tenant.productId))
        )
      ).resolves.toBe(UNIQUE_VIOLATION);

      const first = buildOrder(tenant);
      const second = buildOrder(other);
      const key = 'shared-key';
      await db.transaction(async (tx) => {
        const [a] = await tx
          .insert(orders)
          .values({ ...first.order, orderSequence: 1, idempotencyKey: key })
          .returning();
        await tx.insert(orderItems).values(first.items(a!.id));
        const [b] = await tx
          .insert(orders)
          .values({ ...second.order, orderSequence: 1, idempotencyKey: key })
          .returning();
        await tx.insert(orderItems).values(second.items(b!.id));
      });
      await expect(
        rejectedPgCode(
          db.insert(orders).values({ ...first.order, orderSequence: 2, idempotencyKey: key })
        )
      ).resolves.toBe(UNIQUE_VIOLATION);
    });
  });

  describe('integer, status and arithmetic checks', () => {
    it('rejects invalid money, quantity and catalog values', async () => {
      const cases = [
        { salePriceMinor: -1 },
        { salePriceMinor: 1, taxBasisPoints: 10_001 },
        { salePriceMinor: 1, onHand: -1 },
        { salePriceMinor: 1, onHand: 1, reserved: 2 },
        { salePriceMinor: 1, sku: '' },
        { salePriceMinor: 1, purchasePriceMinor: -5 },
        { salePriceMinor: 1, status: 'deleted' as 'active' },
      ];
      for (const extra of cases) {
        await expect(
          rejectedPgCode(
            db.insert(productVariants).values({
              workspaceId: tenant.workspaceId,
              productId: tenant.productId,
              ...extra,
            })
          )
        ).resolves.toBe(CHECK_VIOLATION);
      }
      await expect(
        rejectedPgCode(db.insert(products).values({ workspaceId: tenant.workspaceId, name: '' }))
      ).resolves.toBe(CHECK_VIOLATION);
    });

    it('rejects amounts above the 32-bit integer range outright', async () => {
      const built = buildOrder(tenant);
      await expect(
        rejectedPgCode(
          db.insert(productVariants).values({
            workspaceId: tenant.workspaceId,
            productId: tenant.productId,
            salePriceMinor: 2_147_483_648,
          })
        )
      ).resolves.toBe(NUMERIC_VALUE_OUT_OF_RANGE);
      await expect(
        rejectedPgCode(
          db
            .insert(orders)
            .values({ ...built.order, orderSequence: 1, shippingMinor: 2_147_483_648 })
        )
      ).resolves.toBe(NUMERIC_VALUE_OUT_OF_RANGE);
    });

    it('rejects out-of-range totals and totals that do not add up', async () => {
      const built = buildOrder(tenant);
      const bad = [
        { totalMinor: built.totals.totalMinor + 1 },
        { subtotalMinor: -1 },
        { discountMinor: built.totals.subtotalMinor + 1 },
        { currency: 'USD' as 'INR' },
        { status: 'held' as 'new' },
        { paymentStatus: 'settled' as 'unpaid' },
        { shipPhone: '9812345678' },
        { shipPostalCode: '56001' },
        { shipCountry: 'india' },
        { shipLine2: '' },
        { idempotencyKey: 'has space' },
        { idempotencyKey: '' },
        { requestHash: 'abc' },
        { notes: 'x'.repeat(1001) },
      ];
      for (const extra of bad) {
        await expect(
          rejectedPgCode(db.insert(orders).values({ ...built.order, orderSequence: 1, ...extra }))
        ).resolves.toBe(CHECK_VIOLATION);
      }
    });

    it('accepts a foreign address with a free-form postal code', async () => {
      const built = buildOrder(tenant);
      await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(orders)
          .values({
            ...built.order,
            orderSequence: 1,
            shipCountry: 'GB',
            shipPostalCode: 'SW1A 1AA',
          })
          .returning();
        await tx.insert(orderItems).values(built.items(row!.id));
      });
    });

    it('rejects order states the services forbid', async () => {
      const built = buildOrder(tenant);
      const combos = [
        { status: 'cancelled' as const, fulfilmentStatus: 'packed' as const },
        { status: 'new' as const, fulfilmentStatus: 'packed' as const },
        { status: 'delivered' as const, fulfilmentStatus: 'shipped' as const },
        {
          status: 'returned' as const,
          fulfilmentStatus: 'delivered' as const,
          returnStatus: 'none' as const,
        },
        {
          status: 'returned' as const,
          fulfilmentStatus: 'rto' as const,
          returnStatus: 'approved' as const,
        },
        { status: 'confirmed' as const, returnStatus: 'requested' as const },
      ];
      for (const extra of combos) {
        await expect(
          rejectedPgCode(db.insert(orders).values({ ...built.order, orderSequence: 1, ...extra }))
        ).resolves.toBe(CHECK_VIOLATION);
      }
    });

    it('stores a returned order only after the return is received', async () => {
      const built = buildOrder(tenant);
      await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(orders)
          .values({
            ...built.order,
            orderSequence: 1,
            status: 'returned',
            fulfilmentStatus: 'rto',
            returnStatus: 'received',
          })
          .returning();
        await tx.insert(orderItems).values(built.items(row!.id));
      });
    });

    it('enforces the canonical line arithmetic, including tax rounding, quantity and position', async () => {
      const { order } = await createOrder(db, tenant);
      const line = buildOrder(tenant).items(order.id)[0]!;
      const bad = [
        { position: 3, quantity: 0, grossMinor: 0, netMinor: 0, taxMinor: 0, totalMinor: 0 },
        { position: 3, quantity: 10_001 },
        { position: 0 },
        { position: 101 },
        { position: 3, grossMinor: line.grossMinor + 1 },
        { position: 3, taxMinor: line.taxMinor + 1 },
        { position: 3, totalMinor: line.totalMinor + 1 },
        { position: 3, discountMinor: line.grossMinor + 1 },
        { position: 3, taxBasisPoints: 10_001 },
        { position: 3, productName: '' },
        { position: 3, variantLabel: '' },
      ];
      for (const extra of bad) {
        await expect(
          rejectedPgCode(db.insert(orderItems).values({ ...line, ...extra }))
        ).resolves.toBe(CHECK_VIOLATION);
      }
      await expect(
        rejectedPgCode(db.insert(orderItems).values({ ...line, position: 1 }))
      ).resolves.toBe(UNIQUE_VIOLATION);
    });

    it('rounds line tax half up in the database exactly as the contract does', async () => {
      const { order } = await createOrder(db, tenant, [{ quantity: 1, unitPriceMinor: 250 }]);
      const line = buildOrder(tenant, [{ quantity: 1, unitPriceMinor: 250 }]).items(order.id)[0]!;
      expect(line.taxBasisPoints).toBe(500);
      const rows = await db.select().from(orderItems).where(eq(orderItems.orderId, order.id));
      expect(rows[0]?.taxMinor).toBe(13);
    });

    it('derives a zero-padded order number from the sequence, widening past six digits', async () => {
      const built = buildOrder(tenant);
      const sequences = [7, 999_999, 1_000_000, 12_345_678];
      for (const orderSequence of sequences) {
        await db.transaction(async (tx) => {
          const [row] = await tx
            .insert(orders)
            .values({ ...built.order, orderSequence, idempotencyKey: 'seq-' + orderSequence })
            .returning();
          await tx.insert(orderItems).values(built.items(row!.id));
        });
      }
      const rows = await db
        .select({ orderNumber: orders.orderNumber })
        .from(orders)
        .where(eq(orders.workspaceId, tenant.workspaceId));
      expect(rows.map((row) => row.orderNumber).sort()).toEqual([
        'ORD-000007',
        'ORD-1000000',
        'ORD-12345678',
        'ORD-999999',
      ]);
    });
  });

  describe('commit-time totals', () => {
    it('refuses an order whose totals do not match its lines', async () => {
      const built = buildOrder(tenant);
      await expect(
        rejectedPgCode(
          db.transaction(async (tx) => {
            const [row] = await tx
              .insert(orders)
              .values({
                ...built.order,
                orderSequence: 1,
                taxMinor: built.totals.taxMinor + 1,
                totalMinor: built.totals.totalMinor + 1,
              })
              .returning();
            await tx.insert(orderItems).values(built.items(row!.id));
          })
        )
      ).resolves.toBe(CHECK_VIOLATION);
      expect(await db.select().from(orders)).toHaveLength(0);
    });

    it('refuses an order with no lines and a line added later that breaks the sum', async () => {
      const built = buildOrder(tenant);
      await expect(
        rejectedPgCode(
          db.transaction(async (tx) => {
            await tx.insert(orders).values({ ...built.order, orderSequence: 1 });
          })
        )
      ).resolves.toBe(CHECK_VIOLATION);
      const { order } = await createOrder(db, tenant);
      const line = buildOrder(tenant).items(order.id)[0]!;
      await expect(
        rejectedPgCode(db.insert(orderItems).values({ ...line, position: 2 }))
      ).resolves.toBe(CHECK_VIOLATION);
    });
  });

  describe('immutability and append-only history', () => {
    it('refuses to update or delete order lines', async () => {
      const { order, items } = await createOrder(db, tenant);
      await expect(
        rejectedPgCode(
          db.update(orderItems).set({ unitPriceMinor: 1 }).where(eq(orderItems.id, items[0]!.id))
        )
      ).resolves.toBe(RESTRICT_VIOLATION);
      await expect(
        rejectedPgCode(db.delete(orderItems).where(eq(orderItems.orderId, order.id)))
      ).resolves.toBe(RESTRICT_VIOLATION);
    });

    it('keeps catalog edits from rewriting a placed order', async () => {
      const { order, items } = await createOrder(db, tenant);
      await db
        .update(productVariants)
        .set({ salePriceMinor: 99_999, sku: 'RENAMED' })
        .where(eq(productVariants.id, tenant.variantId));
      await db.update(products).set({ name: 'Renamed' }).where(eq(products.id, tenant.productId));
      const [line] = await db.select().from(orderItems).where(eq(orderItems.id, items[0]!.id));
      expect(line).toMatchObject({ productName: 'Cotton kurta', unitPriceMinor: 10_000 });
      expect((await readOrder(order.id)).totalMinor).toBe(order.totalMinor);
    });

    it('freezes the order snapshot but lets the four states and notes move', async () => {
      const { order } = await createOrder(db, tenant);
      const frozen = [
        { totalMinor: 1 },
        { subtotalMinor: 1 },
        { shipLine1: 'elsewhere' },
        { shipLine2: 'new' },
        { currency: 'INR' as const, customerId: other.customerId },
        { idempotencyKey: 'changed' },
        { requestHash: fakeRequestHash() },
        { orderSequence: 99 },
        { createdAt: new Date(0) },
      ];
      for (const set of frozen) {
        await expect(
          rejectedPgCode(db.update(orders).set(set).where(eq(orders.id, order.id)))
        ).resolves.toMatch(/^(23001|23503)$/);
      }
      await db
        .update(orders)
        .set({
          status: 'confirmed',
          fulfilmentStatus: 'packed',
          notes: 'Gift wrap',
          internalNote: 'VIP',
        })
        .where(eq(orders.id, order.id));
      expect(await readOrder(order.id)).toMatchObject({
        status: 'confirmed',
        fulfilmentStatus: 'packed',
      });
    });

    it('never lets a cancelled or returned order change status, and never deletes an order', async () => {
      const { order } = await createOrder(db, tenant);
      await db.update(orders).set({ status: 'cancelled' }).where(eq(orders.id, order.id));
      await expect(
        rejectedPgCode(
          db.update(orders).set({ status: 'confirmed' }).where(eq(orders.id, order.id))
        )
      ).resolves.toBe(RESTRICT_VIOLATION);
      await expect(
        rejectedPgCode(db.update(orders).set({ status: 'new' }).where(eq(orders.id, order.id)))
      ).resolves.toBe(RESTRICT_VIOLATION);
      await expect(rejectedPgCode(db.delete(orders).where(eq(orders.id, order.id)))).resolves.toBe(
        RESTRICT_VIOLATION
      );
    });

    it('refuses to cancel an order while it is packed', async () => {
      const { order } = await createOrder(db, tenant);
      await db
        .update(orders)
        .set({ status: 'confirmed', fulfilmentStatus: 'packed' })
        .where(eq(orders.id, order.id));
      await expect(
        rejectedPgCode(
          db.update(orders).set({ status: 'cancelled' }).where(eq(orders.id, order.id))
        )
      ).resolves.toBe(CHECK_VIOLATION);
      await db
        .update(orders)
        .set({ status: 'cancelled', fulfilmentStatus: 'unfulfilled' })
        .where(eq(orders.id, order.id));
    });
  });

  describe('stock', () => {
    it('refuses to reserve beyond on-hand or deduct below zero', async () => {
      await expect(
        rejectedPgCode(
          db
            .update(productVariants)
            .set({ reserved: 11 })
            .where(eq(productVariants.id, tenant.variantId))
        )
      ).resolves.toBe(CHECK_VIOLATION);
      await expect(
        rejectedPgCode(
          db
            .update(productVariants)
            .set({ onHand: -1 })
            .where(eq(productVariants.id, tenant.variantId))
        )
      ).resolves.toBe(CHECK_VIOLATION);
    });

    it('records each order-line movement once and keeps the ledger append-only', async () => {
      const { items } = await createOrder(db, tenant);
      const movement = {
        workspaceId: tenant.workspaceId,
        variantId: tenant.variantId,
        orderItemId: items[0]!.id,
        kind: 'reserve' as const,
        quantity: 2,
      };
      await db.insert(stockMovements).values(movement);
      await expect(rejectedPgCode(db.insert(stockMovements).values(movement))).resolves.toBe(
        UNIQUE_VIOLATION
      );
      await db.insert(stockMovements).values({ ...movement, kind: 'deduct' });
      await db.insert(stockMovements).values({
        ...movement,
        kind: 'restock',
        inspected: true,
      });
      await expect(
        rejectedPgCode(
          db.update(stockMovements).set({ quantity: 3 }).where(eq(stockMovements.kind, 'reserve'))
        )
      ).resolves.toBe(RESTRICT_VIOLATION);
      await expect(rejectedPgCode(db.delete(stockMovements))).resolves.toBe(RESTRICT_VIOLATION);
    });

    it('rejects malformed movements: uninspected restock, zero quantity, missing line, stray reason', async () => {
      const { items } = await createOrder(db, tenant);
      const base = {
        workspaceId: tenant.workspaceId,
        variantId: tenant.variantId,
        orderItemId: items[0]!.id,
        kind: 'reserve' as const,
        quantity: 1,
      };
      const bad = [
        { ...base, kind: 'restock' as const },
        { ...base, quantity: 0 },
        { ...base, quantity: 10_001 },
        { ...base, orderItemId: null },
        { ...base, reason: 'oops' },
        { ...base, kind: 'adjustment' as const },
        { ...base, kind: 'adjustment' as const, orderItemId: null, quantity: 0, reason: 'x' },
        { ...base, kind: 'transfer' as 'reserve' },
        { ...base, orderItemId: null, kind: 'adjustment' as const, reason: '' },
      ];
      for (const values of bad) {
        await expect(rejectedPgCode(db.insert(stockMovements).values(values))).resolves.toBe(
          CHECK_VIOLATION
        );
      }
      await db.insert(stockMovements).values({
        workspaceId: tenant.workspaceId,
        variantId: tenant.variantId,
        kind: 'adjustment',
        quantity: -3,
        reason: 'damaged in storage',
        createdByMemberId: tenant.memberId,
      });
    });

    it('lets exactly one of two concurrent reservations take the last unit', async () => {
      await db
        .update(productVariants)
        .set({ onHand: 1, reserved: 0 })
        .where(eq(productVariants.id, tenant.variantId));
      /** Reserves one unit in its own transaction, the way a service will, relying on the check constraint. */
      const reserveOne = () =>
        db.transaction(async (tx) => {
          await tx
            .update(productVariants)
            .set({ reserved: sql`${productVariants.reserved} + 1` })
            .where(eq(productVariants.id, tenant.variantId));
          await new Promise((resolve) => setTimeout(resolve, 150));
        });
      const results = await Promise.allSettled([reserveOne(), reserveOne()]);
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const failed = results.find((result) => result.status === 'rejected');
      expect(failed).toBeDefined();
      expect(await readVariant(tenant.variantId)).toMatchObject({ onHand: 1, reserved: 1 });
    });
  });

  describe('order counter and idempotency', () => {
    it('hands out distinct, gap-free sequences to parallel callers and keeps workspaces apart', async () => {
      const allocate = (workspaceId: string) =>
        db
          .execute<{ allocate_order_sequence: number }>(
            sql`select allocate_order_sequence(${workspaceId}::uuid)`
          )
          .then((rows) => rows[0]!.allocate_order_sequence);
      const mine = await Promise.all(
        Array.from({ length: 25 }, () => allocate(tenant.workspaceId))
      );
      const theirs = await Promise.all(
        Array.from({ length: 5 }, () => allocate(other.workspaceId))
      );
      expect([...mine].sort((a, b) => a - b)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
      expect([...theirs].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);
      const [counter] = await db
        .select()
        .from(orderCounters)
        .where(eq(orderCounters.workspaceId, tenant.workspaceId));
      expect(counter?.nextSequence).toBe(26);
    });

    it('rolls an allocation back with its transaction so numbers stay gap-free', async () => {
      await createOrder(db, tenant);
      await expect(
        db.transaction(async (tx) => {
          await tx.execute(sql`select allocate_order_sequence(${tenant.workspaceId}::uuid)`);
          throw new Error('abort');
        })
      ).rejects.toThrow('abort');
      const second = await createOrder(db, tenant);
      expect(second.order.orderSequence).toBe(2);
    });

    it('rejects an invalid counter value', async () => {
      await expect(
        rejectedPgCode(
          db.insert(orderCounters).values({ workspaceId: tenant.workspaceId, nextSequence: 0 })
        )
      ).resolves.toBe(CHECK_VIOLATION);
    });

    it('lets only one of two concurrent creates with the same idempotency key win', async () => {
      const built = buildOrder(tenant);
      const key = 'same-key-' + randomUUID();
      /** Creates the order and its lines under the shared key. */
      const create = () =>
        db.transaction(async (tx) => {
          const rows = await tx.execute<{ allocate_order_sequence: number }>(
            sql`select allocate_order_sequence(${tenant.workspaceId}::uuid)`
          );
          const [row] = await tx
            .insert(orders)
            .values({
              ...built.order,
              orderSequence: rows[0]!.allocate_order_sequence,
              idempotencyKey: key,
            })
            .returning();
          await tx.insert(orderItems).values(built.items(row!.id));
        });
      const results = await Promise.allSettled([create(), create(), create()]);
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      for (const result of results) {
        if (result.status === 'rejected') {
          await expect(rejectedPgCode(Promise.reject(result.reason))).resolves.toBe(
            UNIQUE_VIOLATION
          );
        }
      }
      const stored = await db
        .select()
        .from(orders)
        .where(and(eq(orders.workspaceId, tenant.workspaceId), eq(orders.idempotencyKey, key)));
      expect(stored).toHaveLength(1);
      expect(stored[0]?.orderSequence).toBe(1);
    });
  });

  describe('payment ledger', () => {
    it('refuses an overpayment and a refund above the net paid', async () => {
      const { order } = await createOrder(db, tenant);
      const total = order.totalMinor;
      await expect(
        rejectedPgCode(addPaymentEntry(db, tenant, order.id, 'payment', total + 1))
      ).resolves.toBe(CHECK_VIOLATION);
      await expect(
        rejectedPgCode(addPaymentEntry(db, tenant, order.id, 'refund', 1))
      ).resolves.toBe(CHECK_VIOLATION);
      await addPaymentEntry(db, tenant, order.id, 'payment', 1_000);
      await expect(
        rejectedPgCode(addPaymentEntry(db, tenant, order.id, 'refund', 1_001))
      ).resolves.toBe(CHECK_VIOLATION);
      await expect(
        rejectedPgCode(addPaymentEntry(db, tenant, order.id, 'payment', total - 999))
      ).resolves.toBe(CHECK_VIOLATION);
      expect((await readOrder(order.id)).paymentStatus).toBe('partially_paid');
    });

    it('keeps payment status derived from the ledger exactly as the contract derives it', async () => {
      const { order } = await createOrder(db, tenant);
      const total = order.totalMinor;
      const steps: LedgerAmount[] = [];
      const plan: LedgerAmount[] = [
        { kind: 'payment', amountMinor: 1_000 },
        { kind: 'payment', amountMinor: total - 1_000 },
        { kind: 'refund', amountMinor: 500 },
        { kind: 'payment', amountMinor: 500 },
        { kind: 'refund', amountMinor: total },
      ];
      expect((await readOrder(order.id)).paymentStatus).toBe(derivePaymentStatus(total, []));
      for (const entry of plan) {
        await addPaymentEntry(db, tenant, order.id, entry.kind, entry.amountMinor);
        steps.push(entry);
        expect((await readOrder(order.id)).paymentStatus).toBe(derivePaymentStatus(total, steps));
      }
      expect((await readOrder(order.id)).paymentStatus).toBe('refunded');
    });

    it('leaves a retried idempotency key to the unique constraint instead of a false overpayment', async () => {
      const { order } = await createOrder(db, tenant);
      await addPaymentEntry(db, tenant, order.id, 'payment', order.totalMinor, 'retry-key');
      await expect(
        rejectedPgCode(
          addPaymentEntry(db, tenant, order.id, 'payment', order.totalMinor, 'retry-key')
        )
      ).resolves.toBe(UNIQUE_VIOLATION);
      expect(await db.select().from(orderPaymentEntries)).toHaveLength(1);
    });

    it('reports a concurrent retry with the same key as a duplicate, never as an overpayment', async () => {
      const { order } = await createOrder(db, tenant);
      const key = 'concurrent-retry-' + randomUUID();
      const results = await Promise.allSettled(
        Array.from({ length: 4 }, () =>
          addPaymentEntry(db, tenant, order.id, 'payment', order.totalMinor, key)
        )
      );
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      for (const result of results) {
        if (result.status === 'rejected') {
          await expect(rejectedPgCode(Promise.reject(result.reason))).resolves.toBe(
            UNIQUE_VIOLATION
          );
        }
      }
      expect(await db.select().from(orderPaymentEntries)).toHaveLength(1);
    });

    it('is append-only and validates amount, method, reference and key shape', async () => {
      const { order } = await createOrder(db, tenant);
      await addPaymentEntry(db, tenant, order.id, 'payment', 100);
      await expect(
        rejectedPgCode(db.update(orderPaymentEntries).set({ amountMinor: 1 }))
      ).resolves.toBe(RESTRICT_VIOLATION);
      await expect(rejectedPgCode(db.delete(orderPaymentEntries))).resolves.toBe(
        RESTRICT_VIOLATION
      );
      const base = {
        workspaceId: tenant.workspaceId,
        orderId: order.id,
        kind: 'payment' as const,
        amountMinor: 1,
        method: 'cod' as const,
        recordedByMemberId: tenant.memberId,
        idempotencyKey: 'shape-' + randomUUID(),
        requestHash: fakeRequestHash(),
      };
      const bad = [
        { amountMinor: 0 },
        { amountMinor: -5 },
        { method: 'razorpay' as 'cod' },
        { kind: 'chargeback' as 'payment' },
        { reference: '' },
        { reference: 'r'.repeat(129) },
        { idempotencyKey: 'has space' },
        { requestHash: 'nothex' },
      ];
      for (const extra of bad) {
        await expect(
          rejectedPgCode(db.insert(orderPaymentEntries).values({ ...base, ...extra }))
        ).resolves.toBe(CHECK_VIOLATION);
      }
      await db
        .insert(orderPaymentEntries)
        .values({ ...base, reference: 'UTR123', idempotencyKey: 'ok-' + randomUUID() });
    });

    it('lets exactly one of several concurrent payments take the last of the remaining amount', async () => {
      const { order } = await createOrder(db, tenant);
      const total = order.totalMinor;
      await addPaymentEntry(db, tenant, order.id, 'payment', total - 100);
      const results = await Promise.allSettled(
        Array.from({ length: 4 }, () => addPaymentEntry(db, tenant, order.id, 'payment', 100))
      );
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const entries = await db
        .select()
        .from(orderPaymentEntries)
        .where(eq(orderPaymentEntries.orderId, order.id));
      expect(entries.reduce((sum, entry) => sum + entry.amountMinor, 0)).toBe(total);
      expect((await readOrder(order.id)).paymentStatus).toBe('paid');
    });

    it('records a refund against a cancelled order without changing its state', async () => {
      const { order } = await createOrder(db, tenant);
      await addPaymentEntry(db, tenant, order.id, 'payment', 500);
      await db.update(orders).set({ status: 'cancelled' }).where(eq(orders.id, order.id));
      await addPaymentEntry(db, tenant, order.id, 'refund', 500);
      expect(await readOrder(order.id)).toMatchObject({
        status: 'cancelled',
        paymentStatus: 'refunded',
      });
    });
  });

  describe('row level security', () => {
    it('has RLS enabled and no policies on every order table', async () => {
      const rows = await db.execute<{
        relname: string;
        relrowsecurity: boolean;
        policies: number;
      }>(sql`
        select c.relname, c.relrowsecurity,
          (select count(*)::int from pg_policy p where p.polrelid = c.oid) as policies
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname in
          ('products','product_variants','order_counters','orders','order_items','stock_movements','order_payment_entries')`);
      expect(rows).toHaveLength(7);
      for (const row of rows) {
        expect(row.relrowsecurity).toBe(true);
        expect(row.policies).toBe(0);
      }
    });
  });
});
