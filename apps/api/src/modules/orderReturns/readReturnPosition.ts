import {
  WorkspaceStatus,
  isWorkspaceRole,
  returnPositionResponseSchema,
  roleHasPermission,
  type ReturnPositionLedgerState,
  type ReturnPositionLine,
  type ReturnPositionResponse,
} from '@repo/contracts';
import {
  orderItems,
  orders,
  stockMovements,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';

import { OrderRequestError } from '../orders/errors';
import { ORDER_READ_TRANSACTION } from '../orders/constants';
import { classifyLedger } from '../orders/fulfilOrder';
import { RETURN_LEDGER_FAULT, UUID_PATTERN } from './constants';
import type { ReturnPositionRequest } from './types';

type ItemRow = typeof orderItems.$inferSelect;
type MovementRow = typeof stockMovements.$inferSelect;

/** Reads how the order's stock record stands: deducted, never deducted (unshipped or cancelled), or not matching its lines. */
function readLedgerState(items: ItemRow[], movements: MovementRow[]): ReturnPositionLedgerState {
  try {
    return classifyLedger(items, movements, true) === 'deducted' ? 'deducted' : 'not_deducted';
  } catch (error) {
    if (!(error instanceof Error) || error.message !== RETURN_LEDGER_FAULT) {
      throw error;
    }
    // A release-only record (a cancelled order) is not a fault; anything that deducted or restocked but fails the check is.
    const touchedShelf = movements.some(
      (movement) => movement.kind === 'deduct' || movement.kind === 'restock'
    );
    return touchedShelf ? 'inconsistent' : 'not_deducted';
  }
}

/** Builds each line's position from its own deduct and restock rows; a line of an untrusted record reports nothing deducted or restocked. */
function buildLines(
  items: ItemRow[],
  movements: MovementRow[],
  ledger: ReturnPositionLedgerState
): ReturnPositionLine[] {
  return items.map((item) => {
    const own = movements.filter((movement) => movement.orderItemId === item.id);
    const trusted = ledger === 'deducted';
    return {
      orderItemId: item.id,
      orderedQuantity: item.quantity,
      deductedQuantity: trusted ? (own.find((m) => m.kind === 'deduct')?.quantity ?? 0) : 0,
      restockedQuantity: trusted ? (own.find((m) => m.kind === 'restock')?.quantity ?? null) : null,
    };
  });
}

/**
 * Reads the return and restock position of one order in a consistent read-only snapshot: the member is
 * re-checked against the workspace and must still belong to the signed-in session user, the order is found only inside it, and every figure comes from the
 * order's own lines and stock movements. Nothing is written, no stock level, payment or refund is returned,
 * and a missing, malformed or other-workspace order is one not-found.
 */
export async function readReturnPosition(
  db: Database,
  { workspaceId, memberId, userId, permissions, orderId, role }: ReturnPositionRequest
): Promise<ReturnPositionResponse> {
  if (
    !permissions.includes('orders.read') ||
    !UUID_PATTERN.test(workspaceId) ||
    !UUID_PATTERN.test(memberId) ||
    !UUID_PATTERN.test(userId)
  ) {
    throw new OrderRequestError('forbidden');
  }
  if (!UUID_PATTERN.test(orderId)) {
    throw new OrderRequestError('not_found');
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
      !roleHasPermission(member.role, 'orders.read') ||
      (role !== undefined && member.role !== role)
    ) {
      throw new OrderRequestError('forbidden');
    }
    const [order] = await tx
      .select()
      .from(orders)
      .where(and(eq(orders.workspaceId, workspaceId), eq(orders.id, orderId)));
    if (!order) {
      throw new OrderRequestError('not_found');
    }
    const items = await tx
      .select()
      .from(orderItems)
      .where(and(eq(orderItems.workspaceId, workspaceId), eq(orderItems.orderId, order.id)))
      .orderBy(asc(orderItems.position));
    // The sealed line count must match, otherwise the position would be read from a partial order.
    if (items.length === 0 || items.length !== order.lineCount) {
      throw new Error('order_lines_inconsistent');
    }
    const movements = await tx
      .select()
      .from(stockMovements)
      .where(
        and(
          eq(stockMovements.workspaceId, workspaceId),
          inArray(
            stockMovements.orderItemId,
            items.map((item) => item.id)
          )
        )
      );
    const ledger = readLedgerState(items, movements);
    const lines = buildLines(items, movements, ledger);
    return returnPositionResponseSchema.parse({
      orderId: order.id,
      orderVersion: order.version,
      status: order.status,
      fulfilmentStatus: order.fulfilmentStatus,
      returnStatus: order.returnStatus,
      ledger,
      restockOpen:
        ledger === 'deducted' &&
        order.returnStatus === 'received' &&
        lines.some((line) => line.deductedQuantity > 0 && line.restockedQuantity === null),
      lines,
    });
  }, ORDER_READ_TRANSACTION);
}
