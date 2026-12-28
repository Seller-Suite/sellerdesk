import { randomUUID } from 'node:crypto';

import { calculateLineAmounts, calculateOrderTotals } from '@repo/contracts';
import {
  type Database,
  customers,
  orderItems,
  orderPaymentEntries,
  orders,
  productVariants,
  products,
  workspaceMembers,
} from '@repo/database';
import { eq, sql } from 'drizzle-orm';

import { inboxTenant } from './inboxFixtures';

export const SHIPPING_ADDRESS = {
  shipRecipientName: 'Asha Rao',
  shipPhone: '+919812345678',
  shipLine1: '12 MG Road',
  shipCity: 'Bengaluru',
  shipState: 'Karnataka',
  shipPostalCode: '560001',
  shipCountry: 'IN',
};

/** A synthetic 64-character hex request hash. */
export function fakeRequestHash() {
  return randomUUID().replaceAll('-', '').repeat(2);
}

export type OrderTenant = Awaited<ReturnType<typeof orderTenant>>;

/** A synthetic tenant (or an existing inbox tenant, extended) with an actor user, a customer and one active product variant holding 10 units. */
export async function orderTenant(
  db: Database,
  onHand = 10,
  tenant?: Awaited<ReturnType<typeof inboxTenant>>
) {
  tenant ??= await inboxTenant(db);
  const [member] = await db
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(eq(workspaceMembers.id, tenant.memberId));
  const userId = member!.userId!;
  const [customer] = await db
    .insert(customers)
    .values({ workspaceId: tenant.workspaceId, displayName: 'Synthetic Customer' })
    .returning();
  const [product] = await db
    .insert(products)
    .values({ workspaceId: tenant.workspaceId, name: 'Cotton kurta' })
    .returning();
  const [variant] = await db
    .insert(productVariants)
    .values({
      workspaceId: tenant.workspaceId,
      productId: product!.id,
      sku: 'KUR-' + randomUUID().slice(0, 8),
      label: 'M / Blue',
      salePriceMinor: 10_000,
      taxBasisPoints: 500,
      onHand,
    })
    .returning();
  return {
    ...tenant,
    userId,
    customerId: customer!.id,
    productId: product!.id,
    variantId: variant!.id,
  };
}

type LineSpec = { quantity: number; unitPriceMinor?: number; discountMinor?: number };

/** Builds consistent order and item values the way the server will: canonical line and order totals. */
export function buildOrder(
  tenant: OrderTenant,
  lines: LineSpec[] = [{ quantity: 2 }],
  shipping = 0
) {
  const specs = lines.map((line) => ({
    unitPriceMinor: line.unitPriceMinor ?? 10_000,
    quantity: line.quantity,
    discountMinor: line.discountMinor ?? 0,
    taxBasisPoints: 500,
  }));
  const totals = calculateOrderTotals(specs, shipping);
  const order = {
    workspaceId: tenant.workspaceId,
    customerId: tenant.customerId,
    currency: 'INR' as const,
    subtotalMinor: totals.subtotalMinor,
    discountMinor: totals.discountMinor,
    taxMinor: totals.taxMinor,
    shippingMinor: totals.shippingMinor,
    totalMinor: totals.totalMinor,
    ...SHIPPING_ADDRESS,
    createdByUserId: tenant.userId,
    idempotencyKey: 'order-' + randomUUID(),
    requestHash: fakeRequestHash(),
  };
  const items = (orderId: string) =>
    specs.map((spec, index) => {
      const amounts = calculateLineAmounts(spec);
      return {
        workspaceId: tenant.workspaceId,
        orderId,
        position: index + 1,
        variantId: tenant.variantId,
        productName: 'Cotton kurta',
        variantLabel: 'M / Blue',
        sku: 'KUR-M-BL',
        quantity: spec.quantity,
        unitPriceMinor: spec.unitPriceMinor,
        taxBasisPoints: spec.taxBasisPoints,
        discountMinor: amounts.discountMinor,
        grossMinor: amounts.grossMinor,
        netMinor: amounts.netMinor,
        taxMinor: amounts.taxMinor,
        totalMinor: amounts.totalMinor,
      };
    });
  return { order, items, totals };
}

/** Allocates the next sequence and inserts a consistent order with its lines in one transaction. */
export async function createOrder(
  db: Database,
  tenant: OrderTenant,
  lines?: LineSpec[],
  shipping = 0
) {
  const built = buildOrder(tenant, lines, shipping);
  return db.transaction(async (tx) => {
    const rows = await tx.execute<{ allocate_order_sequence: number }>(
      sql`select allocate_order_sequence(${tenant.workspaceId}::uuid)`
    );
    const orderSequence = rows[0]!.allocate_order_sequence;
    const [order] = await tx
      .insert(orders)
      .values({ ...built.order, orderSequence })
      .returning();
    const inserted = await tx.insert(orderItems).values(built.items(order!.id)).returning();
    return { order: order!, items: inserted, totals: built.totals };
  });
}

/** Appends one ledger entry for an order with a fresh idempotency key. */
export function addPaymentEntry(
  db: Database,
  tenant: OrderTenant,
  orderId: string,
  kind: 'payment' | 'refund',
  amountMinor: number,
  idempotencyKey: string = 'pay-' + randomUUID()
) {
  return db.insert(orderPaymentEntries).values({
    workspaceId: tenant.workspaceId,
    orderId,
    kind,
    amountMinor,
    method: 'upi',
    recordedByUserId: tenant.userId,
    idempotencyKey,
    requestHash: fakeRequestHash(),
  });
}
