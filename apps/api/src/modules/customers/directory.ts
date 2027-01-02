import {
  CUSTOMER_DIRECTORY_PAGE_SIZE,
  CUSTOMER_DIRECTORY_RECENT_ORDERS_LIMIT,
  CUSTOMER_DIRECTORY_TAGS_LIMIT,
  customerDirectoryDetailSchema,
  customerDirectoryListBodySchema,
  customerDirectoryListResponseSchema,
  isWorkspaceRole,
  roleHasPermission,
  WorkspaceStatus,
  type CustomerDirectoryDetail,
  type CustomerDirectoryListResponse,
  type Permission,
} from '@repo/contracts';
import {
  customers,
  customerTags,
  inboxChannels,
  inboxContacts,
  orders,
  tags,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { and, asc, desc, eq, isNull, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';

import {
  CUSTOMER_DIRECTORY_ORDERS_PERMISSION,
  CUSTOMER_DIRECTORY_READ_PERMISSION,
  CUSTOMER_DIRECTORY_READ_TRANSACTION,
} from './constants';
import { CustomerDirectoryError } from './errors';
import type { CustomerDirectoryDetailRequest, CustomerDirectoryListRequest } from './types';
import {
  containsPattern,
  decodeCustomerCursor,
  encodeCustomerCursor,
  phoneDigitsFragment,
} from './utils';

const uuid = z.uuid();
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

/** Returns whether the verified ids are well-formed and the middleware claim includes the read permission. */
function isWellFormedClaim({
  workspaceId,
  memberId,
  userId,
  permissions,
}: CustomerDirectoryListRequest | CustomerDirectoryDetailRequest): boolean {
  return (
    [workspaceId, memberId, userId].every((id) => uuid.safeParse(id).success) &&
    permissions.includes(CUSTOMER_DIRECTORY_READ_PERMISSION)
  );
}

/**
 * Re-reads the caller's live membership inside the read transaction and refuses unless the member is
 * active, the workspace is active and the current role still grants the permission. Returns whether
 * the request claim and the live role both grant order reads.
 */
async function authorizeLiveMember(
  tx: Transaction,
  {
    workspaceId,
    memberId,
    userId,
    permissions,
  }: { workspaceId: string; memberId: string; userId: string; permissions: readonly Permission[] }
): Promise<{ canReadOrders: boolean }> {
  const [member] = await tx
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspaceId),
        eq(workspaceMembers.id, memberId),
        eq(workspaceMembers.userId, userId),
        isNull(workspaceMembers.removedAt),
        eq(workspaces.status, WorkspaceStatus.ACTIVE)
      )
    );
  const role = member?.role;
  if (
    !role ||
    !isWorkspaceRole(role) ||
    !roleHasPermission(role, CUSTOMER_DIRECTORY_READ_PERMISSION)
  ) {
    throw new CustomerDirectoryError('forbidden');
  }
  // Least authority: order data needs the permission in the request's claim AND in the live stored role.
  return {
    canReadOrders:
      permissions.includes(CUSTOMER_DIRECTORY_ORDERS_PERMISSION) &&
      roleHasPermission(role, CUSTOMER_DIRECTORY_ORDERS_PERMISSION),
  };
}

/** Lists one stable, tenant-bound page of current customers, optionally filtered by an explicit search. */
export async function listCustomerDirectory(
  db: Database,
  request: CustomerDirectoryListRequest
): Promise<CustomerDirectoryListResponse> {
  if (!isWellFormedClaim(request)) throw new CustomerDirectoryError('forbidden');
  const input = customerDirectoryListBodySchema.safeParse(request.body);
  if (!input.success) throw new CustomerDirectoryError('validation_failed');
  const { search, cursor } = input.data;
  const after = cursor === undefined ? null : decodeCustomerCursor(cursor);
  if (cursor !== undefined && !after) throw new CustomerDirectoryError('validation_failed');

  return db.transaction(async (tx) => {
    await authorizeLiveMember(tx, request);
    const digits = search ? phoneDigitsFragment(search) : null;
    const matches = search
      ? or(
          sql`${customers.displayName} ilike ${containsPattern(search)} escape '!'`,
          digits
            ? sql`${customers.phoneE164} ilike ${containsPattern(digits)} escape '!'`
            : undefined
        )
      : undefined;
    const rows = await tx
      .select({
        customerId: customers.id,
        displayName: customers.displayName,
        phoneLast4: sql<string | null>`right(${customers.phoneE164}, 4)`,
      })
      .from(customers)
      .where(
        and(
          eq(customers.workspaceId, request.workspaceId),
          isNull(customers.erasedAt),
          matches,
          after
            ? sql`(${customers.displayName}, ${customers.id}) > (${after.displayName}, ${after.id}::uuid)`
            : undefined
        )
      )
      .orderBy(asc(customers.displayName), asc(customers.id))
      .limit(CUSTOMER_DIRECTORY_PAGE_SIZE + 1);
    const items = rows.slice(0, CUSTOMER_DIRECTORY_PAGE_SIZE);
    const last = items.at(-1);
    return customerDirectoryListResponseSchema.parse({
      items,
      nextCursor:
        rows.length > CUSTOMER_DIRECTORY_PAGE_SIZE && last
          ? encodeCustomerCursor(last.displayName, last.customerId)
          : null,
    });
  }, CUSTOMER_DIRECTORY_READ_TRANSACTION);
}

/** Reads one tenant-bound, current customer's masked profile; order data needs the order read permission too. */
export async function getCustomerDirectoryDetail(
  db: Database,
  request: CustomerDirectoryDetailRequest
): Promise<CustomerDirectoryDetail> {
  if (!isWellFormedClaim(request)) throw new CustomerDirectoryError('forbidden');
  if (!uuid.safeParse(request.customerId).success) throw new CustomerDirectoryError('not_found');

  return db.transaction(
    (tx) => readCustomerDirectoryDetailInSnapshot(tx, request),
    CUSTOMER_DIRECTORY_READ_TRANSACTION
  );
}

/** Reuse the existing masked directory projection and permission checks in a caller-owned read-only snapshot. */
export async function readCustomerDirectoryDetailInSnapshot(
  tx: Transaction,
  request: CustomerDirectoryDetailRequest
): Promise<CustomerDirectoryDetail> {
  if (!isWellFormedClaim(request)) throw new CustomerDirectoryError('forbidden');
  if (!uuid.safeParse(request.customerId).success) throw new CustomerDirectoryError('not_found');
  const { canReadOrders } = await authorizeLiveMember(tx, request);
  const { workspaceId, customerId } = request;
  const [customer] = await tx
    .select({
      customerId: customers.id,
      displayName: customers.displayName,
      phoneLast4: sql<string | null>`right(${customers.phoneE164}, 4)`,
      customerSince: customers.createdAt,
    })
    .from(customers)
    .where(
      and(
        eq(customers.workspaceId, workspaceId),
        eq(customers.id, customerId),
        isNull(customers.erasedAt)
      )
    );
  if (!customer) throw new CustomerDirectoryError('not_found');

  const channelRows = await tx
    .selectDistinct({ type: inboxChannels.type })
    .from(inboxContacts)
    .innerJoin(
      inboxChannels,
      and(
        eq(inboxChannels.workspaceId, inboxContacts.workspaceId),
        eq(inboxChannels.id, inboxContacts.channelId)
      )
    )
    .where(
      and(eq(inboxContacts.workspaceId, workspaceId), eq(inboxContacts.customerId, customerId))
    )
    .orderBy(asc(inboxChannels.type));
  const tagRows = await tx
    .select({ name: tags.name })
    .from(customerTags)
    .innerJoin(
      tags,
      and(eq(tags.workspaceId, customerTags.workspaceId), eq(tags.id, customerTags.tagId))
    )
    .where(and(eq(customerTags.workspaceId, workspaceId), eq(customerTags.customerId, customerId)))
    .orderBy(asc(tags.nameKey))
    .limit(CUSTOMER_DIRECTORY_TAGS_LIMIT);

  const orderSummary = canReadOrders ? await readOrderSummary(tx, workspaceId, customerId) : null;
  return customerDirectoryDetailSchema.parse({
    customerId: customer.customerId,
    displayName: customer.displayName,
    phoneLast4: customer.phoneLast4,
    channels: channelRows.map((row) => row.type),
    customerSince: customer.customerSince.toISOString(),
    tags: tagRows.map((row) => row.name),
    orders: orderSummary,
  });
}

/** Counts a customer's orders, totals their non-cancelled value and lists the latest few. */
async function readOrderSummary(tx: Transaction, workspaceId: string, customerId: string) {
  const scope = and(eq(orders.workspaceId, workspaceId), eq(orders.customerId, customerId));
  const [totals] = await tx
    .select({
      totalOrders: sql<number>`count(*)::int`,
      totalSpent: sql<string>`coalesce(sum(${orders.totalMinor}) filter (where ${ne(orders.status, 'cancelled')}), 0)::text`,
    })
    .from(orders)
    .where(scope);
  const recent = await tx
    .select({
      orderId: orders.id,
      orderNumber: orders.orderNumber,
      status: orders.status,
      placedAt: orders.createdAt,
      totalMinor: orders.totalMinor,
      currency: orders.currency,
    })
    .from(orders)
    .where(scope)
    .orderBy(desc(orders.createdAt), desc(orders.id))
    .limit(CUSTOMER_DIRECTORY_RECENT_ORDERS_LIMIT);
  return {
    totalOrders: totals?.totalOrders ?? 0,
    totalSpentMinor: Number(totals?.totalSpent ?? '0'),
    currency: 'INR' as const,
    recent: recent.map((order) => ({ ...order, placedAt: order.placedAt.toISOString() })),
  };
}
