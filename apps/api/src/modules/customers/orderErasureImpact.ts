import { PERMISSIONS, roleHasPermission, WorkspaceRole, WorkspaceStatus } from '@repo/contracts';
import {
  customers,
  orders,
  orderItems,
  orderPaymentEntries,
  workspaceMembers,
  workspaces,
} from '@repo/database';
import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';

const contextSchema = z.strictObject({
  userId: z.uuid(),
  workspace: z.strictObject({
    workspaceId: z.uuid(),
    memberId: z.uuid(),
    role: z.enum(WorkspaceRole),
    permissions: z.array(z.enum(PERMISSIONS)).max(PERMISSIONS.length),
  }),
});

const countSchema = z
  .union([z.int().nonnegative(), z.string().regex(/^\d+$/).transform(Number)])
  .pipe(z.int().nonnegative());
const countsSchema = z.strictObject({
  orders: countSchema,
  shippingSnapshots: countSchema,
  orderNotes: countSchema,
  internalNotes: countSchema,
  orderLineSnapshots: countSchema,
  paymentEntries: countSchema,
  paymentReferences: countSchema,
});

type PreviewContext = z.infer<typeof contextSchema>;
type ImpactCounts = z.infer<typeof countsSchema>;

// The postgres-js Database.execute method satisfies this narrow read port.
// No mutation, transactions, or schema-management methods are exposed here.
type ReadDatabase = { execute(query: SQL): PromiseLike<readonly unknown[]> };

/** Count only rows from one authorized customer; use one statement to avoid inconsistent snapshots. */
function buildImpactQuery(context: PreviewContext, customerId: string): SQL {
  const { userId, workspace } = context;
  return sql`
    with eligible_customer as (
      select ${customers.id}, ${customers.workspaceId}
      from ${customers}
      inner join ${workspaces} on ${workspaces.id} = ${customers.workspaceId}
      inner join ${workspaceMembers} on ${workspaceMembers.workspaceId} = ${customers.workspaceId}
      where ${customers.workspaceId} = ${workspace.workspaceId}
        and ${customers.id} = ${customerId}
        and ${workspaceMembers.id} = ${workspace.memberId}
        and ${workspaceMembers.userId} = ${userId}
        and ${workspaceMembers.role} = ${workspace.role}
        and ${workspaceMembers.removedAt} is null
        and ${workspaces.status} = ${WorkspaceStatus.ACTIVE}
    ), impacted_orders as (
      select ${orders.id}, ${orders.workspaceId},
        ${orders.shipRecipientName} is not null as has_shipping_snapshot,
        ${orders.notes} is not null as has_note,
        ${orders.internalNote} is not null as has_internal_note
      from ${orders}
      inner join eligible_customer
        on ${orders.workspaceId} = eligible_customer.workspace_id
        and ${orders.customerId} = eligible_customer.id
    ), impacted_payments as (
      select ${orderPaymentEntries.reference} is not null as has_reference
      from ${orderPaymentEntries}
      inner join impacted_orders
        on ${orderPaymentEntries.workspaceId} = impacted_orders.workspace_id
        and ${orderPaymentEntries.orderId} = impacted_orders.id
    )
    select
      (select count(*) from impacted_orders) as "orders",
      (select count(*) from impacted_orders where has_shipping_snapshot) as "shippingSnapshots",
      (select count(*) from impacted_orders where has_note) as "orderNotes",
      (select count(*) from impacted_orders where has_internal_note) as "internalNotes",
      (select count(*) from ${orderItems}
        inner join impacted_orders
          on ${orderItems.workspaceId} = impacted_orders.workspace_id
          and ${orderItems.orderId} = impacted_orders.id) as "orderLineSnapshots",
      (select count(*) from impacted_payments) as "paymentEntries",
      (select count(*) from impacted_payments where has_reference) as "paymentReferences"
    from eligible_customer
  `;
}

/**
 * Read-only order impact preview for a server-verified session and workspace membership.
 * The caller must supply trusted middleware context, never a request-body identity.
 * A removed member, stale role, other tenant or missing customer returns no preview.
 */
export async function previewCustomerOrderErasure(
  db: ReadDatabase,
  trustedContext: PreviewContext,
  customerId: unknown
): Promise<
  | { status: 'not_found' | 'forbidden' }
  | {
      status: 'preview';
      counts: ImpactCounts;
      orderHistoryBlocksErasure: boolean;
      execution: 'not_supported';
      financialRetentionPolicy: 'unresolved';
    }
> {
  const parsedContext = contextSchema.safeParse(trustedContext);
  const parsedId = z.uuid().safeParse(customerId);
  if (!parsedContext.success || !parsedId.success) return { status: 'not_found' };
  const context = parsedContext.data;
  if (
    !context.workspace.permissions.includes('customers.erase') ||
    !roleHasPermission(context.workspace.role, 'customers.erase')
  ) {
    return { status: 'forbidden' };
  }
  const [row] = await db.execute(buildImpactQuery(context, parsedId.data));
  if (!row) return { status: 'not_found' };
  const counts = countsSchema.parse(row);
  return {
    status: 'preview',
    counts,
    orderHistoryBlocksErasure: counts.orders > 0,
    execution: 'not_supported',
    financialRetentionPolicy: 'unresolved',
  };
}
