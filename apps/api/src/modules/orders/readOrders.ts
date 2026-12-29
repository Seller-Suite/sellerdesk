import {
  listOrdersResponseSchema,
  orderDetailSchema,
  orderListItemSchema,
  toOrderPaymentSummary,
  toPublicOrder,
  type ListOrdersResponse,
  type OrderDetail,
} from '@repo/contracts';
import { orderItems, orderPaymentEntries, orders, type Database } from '@repo/database';
import { and, asc, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';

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

/** Pages the workspace's orders newest first by order sequence, which is unique per workspace and indexed. */
export async function listOrders(
  db: Database,
  { workspaceId, permissions, query, search }: ListOrdersRequest
): Promise<ListOrdersResponse> {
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
  const canSeeConversation = permissions.includes('inbox.read');

  return db.transaction(async (tx) => {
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

/** Reads one order of the workspace with its line snapshots and payment summary; null when absent there. */
export async function getOrder(
  db: Database,
  { workspaceId, permissions, orderId }: GetOrderRequest
): Promise<OrderDetail | null> {
  return db.transaction(async (tx) => {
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
      conversationId: permissions.includes('inbox.read') ? publicOrder.conversationId : null,
      payment: toOrderPaymentSummary(
        order.totalMinor,
        ledger.paidMinor,
        ledger.refundedMinor,
        order.status
      ),
    });
  }, ORDER_READ_TRANSACTION);
}
