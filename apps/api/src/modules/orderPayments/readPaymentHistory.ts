import {
  WorkspaceStatus,
  isWorkspaceRole,
  paymentHistoryResponseSchema,
  roleHasPermission,
  type PaymentHistoryResponse,
} from '@repo/contracts';
import {
  orderPaymentEntries,
  orders,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { and, desc, eq, isNull, lt, or } from 'drizzle-orm';

import { ORDER_READ_TRANSACTION } from '../orders/constants';
import { LEDGER_MESSAGES, UUID_PATTERN } from './constants';
import { LedgerRequestError } from './errors';
import type { PaymentHistoryRequest } from './types';

/**
 * Reads a bounded page of one order's monetary history in a consistent read-only snapshot. The member
 * is re-checked against the active workspace and must still belong to the signed-in session user with
 * `orders.read`; the order, the cursor anchor and the page all come from that same snapshot. Nothing is
 * written, and a missing, malformed or other-workspace order is one not-found.
 */
export async function readPaymentHistory(
  db: Database,
  { userId, workspaceId, memberId, permissions, orderId, query }: PaymentHistoryRequest
): Promise<PaymentHistoryResponse> {
  if (
    !permissions.includes('orders.read') ||
    !UUID_PATTERN.test(workspaceId) ||
    !UUID_PATTERN.test(memberId) ||
    !UUID_PATTERN.test(userId)
  ) {
    throw new LedgerRequestError('forbidden');
  }
  if (!UUID_PATTERN.test(orderId)) {
    throw new LedgerRequestError('not_found');
  }
  return db.transaction(async (tx) => {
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
    if (
      !member ||
      !isWorkspaceRole(member.role) ||
      !roleHasPermission(member.role, 'orders.read')
    ) {
      throw new LedgerRequestError('forbidden');
    }
    const [order] = await tx
      .select({ id: orders.id })
      .from(orders)
      .where(and(eq(orders.workspaceId, workspaceId), eq(orders.id, orderId)));
    if (!order) {
      throw new LedgerRequestError('not_found');
    }

    const scope = and(
      eq(orderPaymentEntries.workspaceId, workspaceId),
      eq(orderPaymentEntries.orderId, order.id)
    );
    // Resolve the anchor only inside this order; a foreign or deleted entry is indistinguishable from
    // an unknown token. The timestamp has millisecond precision and the UUID breaks ties.
    const [anchor] = query.cursor
      ? await tx
          .select({ id: orderPaymentEntries.id, recordedAt: orderPaymentEntries.recordedAt })
          .from(orderPaymentEntries)
          .where(and(scope, eq(orderPaymentEntries.id, query.cursor)))
      : [];
    if (query.cursor && !anchor) {
      throw new LedgerRequestError('validation_failed', {
        cursor: LEDGER_MESSAGES.INVALID_HISTORY_CURSOR,
      });
    }

    const rows = await tx
      .select({
        id: orderPaymentEntries.id,
        kind: orderPaymentEntries.kind,
        amountMinor: orderPaymentEntries.amountMinor,
        method: orderPaymentEntries.method,
        recordedByMemberId: orderPaymentEntries.recordedByMemberId,
        recordedAt: orderPaymentEntries.recordedAt,
      })
      .from(orderPaymentEntries)
      .where(
        and(
          scope,
          anchor
            ? or(
                lt(orderPaymentEntries.recordedAt, anchor.recordedAt),
                and(
                  eq(orderPaymentEntries.recordedAt, anchor.recordedAt),
                  lt(orderPaymentEntries.id, anchor.id)
                )
              )
            : undefined
        )
      )
      .orderBy(desc(orderPaymentEntries.recordedAt), desc(orderPaymentEntries.id))
      .limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    return paymentHistoryResponseSchema.parse({
      items: page.map((row) => ({ ...row, recordedAt: row.recordedAt.toISOString() })),
      nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
    });
  }, ORDER_READ_TRANSACTION);
}
