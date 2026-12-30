import type { Database } from '@repo/database';
import { sql } from 'drizzle-orm';

import { buildOrder, type OrderTenant } from './orderFixtures';

type LineSpec = { quantity: number; unitPriceMinor?: number; discountMinor?: number };

/**
 * Inserts a consistent order and its lines with raw SQL that names no fulfilment-method column, so it works on a
 * database that has not yet applied the fulfilment-method migration; the order then takes the column default
 * (courier) once that migration runs. The current Drizzle schema cannot be used there: it selects that column.
 */
export async function createOrderBeforeFulfilmentMethod(
  db: Database,
  tenant: OrderTenant,
  lines?: LineSpec[]
): Promise<string> {
  const built = buildOrder(tenant, lines);
  const { order: values } = built;
  return db.transaction(async (tx) => {
    const sequence = await tx.execute<{ allocate_order_sequence: number }>(
      sql`select allocate_order_sequence(${tenant.workspaceId}::uuid)`
    );
    const [row] = await tx.execute<{ id: string }>(sql`
      insert into orders (workspace_id, order_sequence, customer_id, currency, payment_status, subtotal_minor,
        discount_minor, tax_minor, shipping_minor, total_minor, line_count, ship_recipient_name, ship_phone, ship_line1,
        ship_city, ship_state, ship_postal_code, ship_country, created_by_member_id, idempotency_key, request_hash)
      values (${values.workspaceId}, ${sequence[0]!.allocate_order_sequence}, ${values.customerId}, 'INR',
        ${values.paymentStatus}, ${values.subtotalMinor}, ${values.discountMinor}, ${values.taxMinor},
        ${values.shippingMinor}, ${values.totalMinor}, ${values.lineCount}, ${values.shipRecipientName},
        ${values.shipPhone}, ${values.shipLine1}, ${values.shipCity}, ${values.shipState}, ${values.shipPostalCode},
        ${values.shipCountry}, ${values.createdByMemberId}, ${values.idempotencyKey}, ${values.requestHash})
      returning id`);
    for (const item of built.items(row!.id)) {
      await tx.execute(sql`
        insert into order_items (workspace_id, order_id, position, variant_id, product_name, variant_label, sku,
          quantity, unit_price_minor, tax_basis_points, discount_minor, gross_minor, net_minor, tax_minor, total_minor)
        values (${item.workspaceId}, ${item.orderId}, ${item.position}, ${item.variantId}, ${item.productName},
          ${item.variantLabel}, ${item.sku}, ${item.quantity}, ${item.unitPriceMinor}, ${item.taxBasisPoints},
          ${item.discountMinor}, ${item.grossMinor}, ${item.netMinor}, ${item.taxMinor}, ${item.totalMinor})`);
    }
    return row!.id;
  });
}

/** Reads every order as JSON without the fulfilment-method column, so the rows compare equal before and after its migration. */
export async function readOrdersWithoutFulfilmentMethod(db: Database): Promise<unknown[]> {
  const rows = await db.execute<{ row: unknown }>(
    sql`select to_jsonb(o) - 'fulfilment_method' as row from orders o order by o.id`
  );
  return rows.map((entry) => entry.row);
}
