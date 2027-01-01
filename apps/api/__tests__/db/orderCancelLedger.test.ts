import { randomUUID } from 'node:crypto';

import { WorkspaceRole, permissionsForRole, type RecordLedgerEntryInput } from '@repo/contracts';
import {
  orderPaymentEntries,
  orders,
  productVariants,
  stockMovements,
  workspaceMembers,
  type Database,
} from '@repo/database';
import { eq, inArray } from 'drizzle-orm';

import { recordLedgerEntry, type RecordLedgerEntryRequest } from '../../src/modules/orderPayments';
import { cancelOrder } from '../../src/modules/orders/cancelOrder';
import { confirmOrder } from '../../src/modules/orders/confirmOrder';
import { createOrder, orderTenant, type OrderTenant } from '../utils/orderFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

const ADMIN = permissionsForRole(WorkspaceRole.ADMIN);

/** Runs a promise that must reject and returns what it rejected with. */
async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the call to be rejected');
}

describe('order cancellation beside the payment and refund ledger (real Postgres)', () => {
  let test: TestDatabase;
  let db: Database;
  let tenant: OrderTenant;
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
    // The stored role is the authority for the ledger, so the acting member is an admin.
    await db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.ADMIN })
      .where(inArray(workspaceMembers.id, [tenant.memberId]));
    // 2 x 10,000 plus 5% tax: the total is 21,000 minor units, with 2 units reserved once confirmed.
    orderId = (await createOrder(db, tenant)).order.id;
    await confirmOrder(db, {
      workspaceId: tenant.workspaceId,
      memberId: tenant.memberId,
      permissions: ADMIN,
      orderId,
    });
  });

  /** A trusted-caller ledger request for the tenant's order. */
  function ledgerRequest(
    input: RecordLedgerEntryInput,
    idempotencyKey = 'key-' + randomUUID()
  ): RecordLedgerEntryRequest {
    return {
      userId: tenant.userId,
      workspaceId: tenant.workspaceId,
      memberId: tenant.memberId,
      permissions: ADMIN,
      orderId,
      idempotencyKey,
      input,
    };
  }

  // Builds a payment entry input in synthetic test-only minor units.
  const pay = (amountMinor: number) =>
    ({ kind: 'payment', amountMinor, method: 'upi' }) as RecordLedgerEntryInput;
  // Builds a refund entry input in synthetic test-only minor units.
  const refund = (amountMinor: number) =>
    ({ kind: 'refund', amountMinor, method: 'upi' }) as RecordLedgerEntryInput;

  /** The ledger rows of the order in recorded order. */
  function ledgerRows() {
    return db
      .select()
      .from(orderPaymentEntries)
      .where(eq(orderPaymentEntries.orderId, orderId))
      .orderBy(orderPaymentEntries.recordedAt, orderPaymentEntries.id);
  }

  /** The order's stored status and payment status. */
  async function orderState() {
    const [row] = await db
      .select({ status: orders.status, paymentStatus: orders.paymentStatus })
      .from(orders)
      .where(eq(orders.id, orderId));
    return row!;
  }

  /** The tenant variant's stock level. */
  async function stock() {
    const [row] = await db
      .select({ onHand: productVariants.onHand, reserved: productVariants.reserved })
      .from(productVariants)
      .where(eq(productVariants.id, tenant.variantId));
    return row!;
  }

  /** Cancels the order as the tenant's admin through the real service. */
  function cancel() {
    return cancelOrder(db, {
      workspaceId: tenant.workspaceId,
      memberId: tenant.memberId,
      permissions: ADMIN,
      orderId,
    });
  }

  it('releases the reservation and leaves the recorded ledger exactly as it was', async () => {
    const advance = await recordLedgerEntry(db, ledgerRequest(pay(8_000)));
    expect(await stock()).toEqual({ onHand: 10, reserved: 2 });
    const rowsBefore = await ledgerRows();

    const result = await cancel();

    expect(result.replayed).toBe(false);
    expect(await orderState()).toEqual({ status: 'cancelled', paymentStatus: 'partially_paid' });
    expect(result.order.paymentStatus).toBe('partially_paid');
    expect(await ledgerRows()).toEqual(rowsBefore);
    expect(advance.ledger.paymentStatus).toBe('partially_paid');
    // The reservation is released once; the stock ledger shows no payment-driven movement.
    expect(await stock()).toEqual({ onHand: 10, reserved: 0 });
    const movements = await db.select().from(stockMovements);
    expect(movements.map((row) => [row.kind, row.quantity]).sort()).toEqual([
      ['release', 2],
      ['reserve', 2],
    ]);
  });

  it('refuses a new payment on the cancelled order, replays the earlier one and accepts a refund', async () => {
    const earlier = ledgerRequest(pay(8_000), 'earlier-payment');
    const first = await recordLedgerEntry(db, earlier);
    await cancel();
    const rowsBefore = await ledgerRows();

    const refused = await rejection(recordLedgerEntry(db, ledgerRequest(pay(1_000))));
    expect(refused).toMatchObject({ kind: 'order_terminal' });
    expect(await ledgerRows()).toEqual(rowsBefore);

    const replay = await recordLedgerEntry(db, earlier);
    expect(replay.replayed).toBe(true);
    expect(replay.entry).toEqual(first.entry);
    expect(await ledgerRows()).toEqual(rowsBefore);

    const refundRequest = ledgerRequest(refund(8_000), 'refund-after-cancel');
    const refunded = await recordLedgerEntry(db, refundRequest);
    expect(refunded.replayed).toBe(false);
    expect(refunded.ledger.paymentStatus).toBe('refunded');
    expect(await orderState()).toEqual({ status: 'cancelled', paymentStatus: 'refunded' });
    expect(await ledgerRows()).toHaveLength(2);

    // A repeat of the refund and of the cancellation both replay without writing or re-releasing stock.
    expect((await recordLedgerEntry(db, refundRequest)).replayed).toBe(true);
    expect((await cancel()).replayed).toBe(true);
    expect(await ledgerRows()).toHaveLength(2);
    expect(await stock()).toEqual({ onHand: 10, reserved: 0 });
    expect(await db.select().from(stockMovements)).toHaveLength(2);
  });

  it('keeps a refund above the net paid refused after cancellation', async () => {
    await recordLedgerEntry(db, ledgerRequest(pay(8_000)));
    await cancel();
    const error = await rejection(recordLedgerEntry(db, ledgerRequest(refund(8_001))));
    expect(error).toMatchObject({ code: 'REFUND_EXCEEDS_PAID' });
    expect(await ledgerRows()).toHaveLength(1);
    expect(await orderState()).toEqual({ status: 'cancelled', paymentStatus: 'partially_paid' });
  });
});
