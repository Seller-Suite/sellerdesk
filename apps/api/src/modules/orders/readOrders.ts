import {
  WorkspaceStatus,
  isWorkspaceRole,
  listOrdersResponseSchema,
  orderDetailSchema,
  orderListItemSchema,
  permissionsForRole,
  toOrderPaymentSummary,
  toPublicOrder,
  type ListOrdersResponse,
  type OrderDetail,
  type Permission,
} from '@repo/contracts';
import {
  orderItems,
  orderPaymentEntries,
  orders,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { and, asc, desc, eq, gte, inArray, isNull, lt, sql } from 'drizzle-orm';
import { z } from 'zod';

import { ORDER_MESSAGES, ORDER_READ_TRANSACTION } from './constants';
import { OrderRequestError } from './errors';
import type { GetOrderRequest, ListOrdersRequest } from './types';
import { decodeOrderCursor, encodeOrderCursor, toOrderRecord } from './utils';
import {
  decodeOrderSearchCursor,
  encodeOrderSearchCursor,
  orderSearchFingerprint,
  orderSearchPredicate,
} from './orderSearch';

type LedgerTotals = { paidMinor: number; refundedMinor: number };
type ReadTransaction = Parameters<Parameters<Database['transaction']>[0]>[0];

/** The verified session account and the workspace member it acts as; present on every read that must be bound to the live actor. */
export type OrderReadActor = { userId: string; memberId: string };

/** Why a bound read was refused: the session ended (401), actor no longer exists (404), or current role lacks permission (403). */
export class OrderReadAccessError extends Error {
  readonly kind: 'unauthorized' | 'workspace_not_found' | 'forbidden';

  constructor(kind: 'unauthorized' | 'workspace_not_found' | 'forbidden') {
    super(kind);
    this.name = 'OrderReadAccessError';
    this.kind = kind;
  }
}

const actorIdSchema = z.uuid();

/**
 * Re-reads the actor inside the read snapshot: the workspace must be active and the member must still be this
 * user's, not removed. The permissions that count are the claimed ones narrowed to the member's current role, so a
 * stale or widened claim never grants more. It must be the first statement of the transaction so the snapshot that
 * proves the actor is the snapshot the data comes from.
 */
async function verifyOrderReader(
  tx: ReadTransaction,
  workspaceId: string,
  { userId, memberId }: OrderReadActor,
  claimed: readonly Permission[]
): Promise<readonly Permission[]> {
  if (![workspaceId, userId, memberId].every((id) => actorIdSchema.safeParse(id).success)) {
    throw new OrderReadAccessError('workspace_not_found');
  }
  const [row] = await tx
    .select({ role: workspaceMembers.role })
    .from(workspaces)
    .innerJoin(
      workspaceMembers,
      and(
        eq(workspaceMembers.workspaceId, workspaces.id),
        eq(workspaceMembers.id, memberId),
        eq(workspaceMembers.userId, userId),
        isNull(workspaceMembers.removedAt)
      )
    )
    .where(and(eq(workspaces.id, workspaceId), eq(workspaces.status, WorkspaceStatus.ACTIVE)));
  if (!row) {
    throw new OrderReadAccessError('workspace_not_found');
  }
  if (!isWorkspaceRole(row.role)) {
    throw new OrderReadAccessError('forbidden');
  }
  const granted = permissionsForRole(row.role);
  const effective = claimed.filter((permission) => granted.includes(permission));
  if (!effective.includes('orders.read')) {
    throw new OrderReadAccessError('forbidden');
  }
  return effective;
}

/** Folds grouped ledger sums (bigint arrives as a string) into paid and refunded minor units. */
function toLedgerTotals(rows: { kind: string; total: string }[]): LedgerTotals {
  const totals = { paidMinor: 0, refundedMinor: 0 };
  for (const row of rows) {
    if (row.kind === 'payment') {
      totals.paidMinor = Number(row.total);
    } else {
      totals.refundedMinor = Number(row.total);
    }
  }
  return totals;
}

/** Decodes the page cursor against the search context it must be bound to; a bad or foreign cursor is a validation failure. */
function resolveListCursor(
  workspaceId: string,
  permissions: readonly Permission[],
  query: ListOrdersRequest['query'],
  search: ListOrdersRequest['search']
): { afterSequence: number | null; fingerprint: string | undefined } {
  const fingerprint = search
    ? orderSearchFingerprint(workspaceId, permissions, query, search)
    : undefined;
  const afterSequence =
    query.cursor === undefined
      ? null
      : fingerprint
        ? decodeOrderSearchCursor(query.cursor, fingerprint)
        : decodeOrderCursor(query.cursor);
  if (query.cursor !== undefined && afterSequence === null) {
    throw new OrderRequestError('validation_failed', { cursor: ORDER_MESSAGES.INVALID_CURSOR });
  }
  return { afterSequence, fingerprint };
}

/**
 * Pages the workspace's orders newest first by order sequence, which is unique per workspace and indexed. With an
 * `actor`, the session account, member, active workspace and current role are verified in the same snapshot as the
 * page, and only the permissions the role still grants (inbox.read for the conversation link and customer search) apply.
 */
export async function listOrders(
  db: Database,
  { workspaceId, permissions, query, search, actor }: ListOrdersRequest & { actor?: OrderReadActor }
): Promise<ListOrdersResponse> {
  // Without an actor nothing depends on the database, so a bad cursor is refused before a transaction opens.
  const unbound = actor ? null : resolveListCursor(workspaceId, permissions, query, search);

  return db.transaction(async (tx) => {
    const effective = actor
      ? await verifyOrderReader(tx, workspaceId, actor, permissions)
      : permissions;
    const boundSearch = actor && search ? { ...search, ...actor } : search;
    const { afterSequence, fingerprint } =
      unbound ?? resolveListCursor(workspaceId, effective, query, boundSearch);
    const canSeeConversation = effective.includes('inbox.read');
    const rows = await tx
      .select({
        id: orders.id,
        orderSequence: orders.orderSequence,
        orderNumber: orders.orderNumber,
        customerId: orders.customerId,
        conversationId: orders.conversationId,
        currency: orders.currency,
        status: orders.status,
        paymentStatus: orders.paymentStatus,
        fulfilmentStatus: orders.fulfilmentStatus,
        returnStatus: orders.returnStatus,
        totalMinor: orders.totalMinor,
        createdAt: orders.createdAt,
        updatedAt: orders.updatedAt,
      })
      .from(orders)
      .where(
        and(
          eq(orders.workspaceId, workspaceId),
          search ? orderSearchPredicate(workspaceId, search.text, canSeeConversation) : undefined,
          query.status ? eq(orders.status, query.status) : undefined,
          query.paymentStatus ? eq(orders.paymentStatus, query.paymentStatus) : undefined,
          query.fulfilmentStatus ? eq(orders.fulfilmentStatus, query.fulfilmentStatus) : undefined,
          query.returnStatus ? eq(orders.returnStatus, query.returnStatus) : undefined,
          query.customerId ? eq(orders.customerId, query.customerId) : undefined,
          query.orderNumber ? eq(orders.orderNumber, query.orderNumber) : undefined,
          query.createdFrom ? gte(orders.createdAt, new Date(query.createdFrom)) : undefined,
          query.createdTo ? lt(orders.createdAt, new Date(query.createdTo)) : undefined,
          afterSequence === null ? undefined : lt(orders.orderSequence, afterSequence)
        )
      )
      .orderBy(desc(orders.orderSequence))
      .limit(query.limit + 1);

    const page = rows.slice(0, query.limit);
    if (page.length === 0) {
      return listOrdersResponseSchema.parse({ items: [], nextCursor: null });
    }
    const orderIds = page.map((row) => row.id);

    const lineRows = await tx
      .select({
        orderId: orderItems.orderId,
        lineCount: sql<number>`count(*)::int`,
        unitCount: sql<number>`coalesce(sum(${orderItems.quantity}), 0)::int`,
      })
      .from(orderItems)
      .where(and(eq(orderItems.workspaceId, workspaceId), inArray(orderItems.orderId, orderIds)))
      .groupBy(orderItems.orderId);
    const ledgerRows = await tx
      .select({
        orderId: orderPaymentEntries.orderId,
        kind: orderPaymentEntries.kind,
        total: sql<string>`coalesce(sum(${orderPaymentEntries.amountMinor}), 0)::bigint`,
      })
      .from(orderPaymentEntries)
      .where(
        and(
          eq(orderPaymentEntries.workspaceId, workspaceId),
          inArray(orderPaymentEntries.orderId, orderIds)
        )
      )
      .groupBy(orderPaymentEntries.orderId, orderPaymentEntries.kind);

    const lines = new Map(lineRows.map((row) => [row.orderId, row]));
    const items = page.map((row) => {
      const line = lines.get(row.id);
      const ledger = toLedgerTotals(ledgerRows.filter((entry) => entry.orderId === row.id));
      return orderListItemSchema.parse({
        id: row.id,
        orderNumber: row.orderNumber,
        customerId: row.customerId,
        conversationId: canSeeConversation ? row.conversationId : null,
        currency: row.currency,
        status: row.status,
        paymentStatus: row.paymentStatus,
        fulfilmentStatus: row.fulfilmentStatus,
        returnStatus: row.returnStatus,
        lineCount: line?.lineCount ?? 0,
        unitCount: line?.unitCount ?? 0,
        totalMinor: row.totalMinor,
        payment: toOrderPaymentSummary(
          row.totalMinor,
          ledger.paidMinor,
          ledger.refundedMinor,
          row.status
        ),
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      });
    });
    const last = page.at(-1);
    return listOrdersResponseSchema.parse({
      items,
      nextCursor:
        rows.length > query.limit && last
          ? fingerprint
            ? encodeOrderSearchCursor(last.orderSequence, fingerprint)
            : encodeOrderCursor(last.orderSequence)
          : null,
    });
  }, ORDER_READ_TRANSACTION);
}

/** Reads one order of the workspace with its line snapshots and payment summary; null when absent there. With an `actor` it is verified and narrowed in the same snapshot, as for the list. */
export async function getOrder(
  db: Database,
  { workspaceId, permissions, orderId, actor }: GetOrderRequest & { actor?: OrderReadActor }
): Promise<OrderDetail | null> {
  return db.transaction(async (tx) => {
    const effective = actor
      ? await verifyOrderReader(tx, workspaceId, actor, permissions)
      : permissions;
    const [order] = await tx
      .select()
      .from(orders)
      .where(and(eq(orders.workspaceId, workspaceId), eq(orders.id, orderId)));
    if (!order) {
      return null;
    }
    const items = await tx
      .select()
      .from(orderItems)
      .where(and(eq(orderItems.workspaceId, workspaceId), eq(orderItems.orderId, order.id)))
      .orderBy(asc(orderItems.position));
    const ledgerRows = await tx
      .select({
        kind: orderPaymentEntries.kind,
        total: sql<string>`coalesce(sum(${orderPaymentEntries.amountMinor}), 0)::bigint`,
      })
      .from(orderPaymentEntries)
      .where(
        and(
          eq(orderPaymentEntries.workspaceId, workspaceId),
          eq(orderPaymentEntries.orderId, order.id)
        )
      )
      .groupBy(orderPaymentEntries.kind);
    const ledger = toLedgerTotals(ledgerRows);
    const publicOrder = toPublicOrder(toOrderRecord(order, items));
    return orderDetailSchema.parse({
      ...publicOrder,
      conversationId: effective.includes('inbox.read') ? publicOrder.conversationId : null,
      payment: toOrderPaymentSummary(
        order.totalMinor,
        ledger.paidMinor,
        ledger.refundedMinor,
        order.status
      ),
    });
  }, ORDER_READ_TRANSACTION);
}
