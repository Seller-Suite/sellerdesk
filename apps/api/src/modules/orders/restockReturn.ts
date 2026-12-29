import {
  applyStockMovement,
  OrderDomainError,
  type StockLevel,
  type StockMovement,
} from '@repo/contracts';
import { orderItems, productVariants, stockMovements, type Database } from '@repo/database';
import { and, eq, sql } from 'drizzle-orm';

import {
  ORDER_MESSAGES,
  ORDER_RESTOCK_LINES_FIELD,
  ORDER_RETURN_RESTOCK_PERMISSION,
  ORDER_RETURN_STATUS_FIELD,
} from './constants';
import { OrderRequestError } from './errors';
import { classifyLedger, loadLineMovements, lockOrderWithItems } from './fulfilOrder';
import type { RestockReturnRequest, RestockReturnResult, Tx } from './types';
import { authorizeOrderActor, lockVariantLevels, toMemberVisibleOrder } from './utils';

type ItemRow = typeof orderItems.$inferSelect;
type MovementRow = typeof stockMovements.$inferSelect;
type PlannedLine = { item: ItemRow; quantity: number; deducted: number; recorded: number | null };

/** Resolves each requested line against the order: it must be a line of this order and ask for no more than was deducted; also records any restock already on the ledger. */
function planLines(
  request: RestockReturnRequest,
  items: ItemRow[],
  movements: MovementRow[]
): PlannedLine[] {
  const planned = request.lines.map((line) => {
    const item = items.find((candidate) => candidate.id === line.orderItemId);
    const lineMovements = movements.filter((movement) => movement.orderItemId === item?.id);
    const deducted = lineMovements.find((movement) => movement.kind === 'deduct')?.quantity ?? 0;
    const recorded =
      lineMovements.find((movement) => movement.kind === 'restock')?.quantity ?? null;
    return { item, quantity: line.quantity, deducted, recorded };
  });
  if (
    planned.some(
      (line) =>
        !line.item ||
        !Number.isInteger(line.quantity) ||
        line.quantity < 1 ||
        line.quantity > line.deducted
    )
  ) {
    throw new OrderRequestError('validation_failed', {
      [ORDER_RESTOCK_LINES_FIELD]: ORDER_MESSAGES.RESTOCK_LINES_INVALID,
    });
  }
  return planned as PlannedLine[];
}

/** Writes the restock rows and raises on-hand of each locked variant by the restocked total, bumping its version; reserved is never touched. */
async function recordRestocks(
  tx: Tx,
  request: RestockReturnRequest,
  fresh: PlannedLine[],
  movements: MovementRow[],
  levels: Map<string, StockLevel>
): Promise<void> {
  const added = new Map<string, number>();
  for (const line of fresh) {
    const history: StockMovement[] = movements
      .filter((movement) => movement.orderItemId === line.item.id)
      .map((movement) => ({
        orderId: request.orderId,
        lineId: line.item.id,
        kind: movement.kind as StockMovement['kind'],
        quantity: movement.quantity,
      }));
    try {
      const result = applyStockMovement(levels.get(line.item.variantId)!, history, {
        orderId: request.orderId,
        lineId: line.item.id,
        kind: 'restock',
        quantity: line.quantity,
        inspected: true,
      });
      levels.set(line.item.variantId, result.level);
    } catch (error) {
      if (error instanceof OrderDomainError) {
        throw new Error('order_stock_corrupt');
      }
      throw error;
    }
    added.set(line.item.variantId, (added.get(line.item.variantId) ?? 0) + line.quantity);
  }
  await tx.insert(stockMovements).values(
    fresh.map((line) => ({
      workspaceId: request.workspaceId,
      variantId: line.item.variantId,
      orderItemId: line.item.id,
      kind: 'restock' as const,
      quantity: line.quantity,
      inspected: true,
      createdByMemberId: request.memberId,
    }))
  );
  for (const [variantId, quantity] of added) {
    const updated = await tx
      .update(productVariants)
      .set({
        onHand: sql`${productVariants.onHand} + ${quantity}`,
        version: sql`${productVariants.version} + 1`,
        updatedAt: sql`now()`,
      })
      .where(
        and(eq(productVariants.workspaceId, request.workspaceId), eq(productVariants.id, variantId))
      )
      .returning({ id: productVariants.id });
    if (updated.length !== 1) {
      throw new Error('order_stock_corrupt');
    }
  }
}

/** Authorises the actor, locks the order, then the variants of the new lines, and restocks inspected goods of a received return once per line. */
async function restockInTransaction(
  tx: Tx,
  request: RestockReturnRequest
): Promise<RestockReturnResult> {
  const canReadInbox = await authorizeOrderActor(tx, request, ORDER_RETURN_RESTOCK_PERMISSION);
  const { order, items } = await lockOrderWithItems(tx, request);
  const movements = await loadLineMovements(tx, request.workspaceId, items);
  const done = (restocked: PlannedLine[], replayed: boolean): RestockReturnResult => ({
    order: toMemberVisibleOrder(order, items, request.permissions, canReadInbox),
    restocked: restocked.map((line) => ({ orderItemId: line.item.id, quantity: line.quantity })),
    replayed,
  });

  // Every line must be a deducted line of a delivered or rto parcel whose ledger is exactly reserve, deduct and any valid restock.
  if (classifyLedger(items, movements, true) !== 'deducted') {
    throw new Error('order_ledger_inconsistent');
  }
  const planned = planLines(request, items, movements);
  if (planned.some((line) => line.recorded !== null && line.recorded !== line.quantity)) {
    throw new OrderRequestError('idempotency_conflict');
  }
  const fresh = planned.filter((line) => line.recorded === null);
  if (fresh.length === 0) {
    // An exact replay of a restock already recorded; it is only meaningful on a return that was received.
    if (order.returnStatus !== 'received' && order.returnStatus !== 'closed') {
      throw new Error('order_ledger_inconsistent');
    }
    return done(planned, true);
  }
  if (order.returnStatus !== 'received') {
    throw new OrderRequestError('validation_failed', {
      [ORDER_RETURN_STATUS_FIELD]: ORDER_MESSAGES.RETURN_NOT_RESTOCKABLE,
    });
  }
  const variantIds = [...new Set(fresh.map((line) => line.item.variantId))].sort();
  const { levels } = await lockVariantLevels(tx, request.workspaceId, variantIds);
  await recordRestocks(tx, request, fresh, movements, levels);
  return done(planned, false);
}

/**
 * Restocks inspected goods of a received return in one transaction. The caller names order lines and the units
 * that passed inspection; each line may be restocked once, whole or partial, up to the quantity deducted at
 * shipment. The acting member is re-checked and share-locked first, the order is found only inside the
 * workspace and locked, then the variants of the new lines are locked in id order. The ledger must be exactly
 * reserve, deduct and any valid earlier restock or the step fails closed. An identical retry replays with
 * nothing written, a retry with another quantity for a restocked line is a conflict, and a restock on a
 * return that is not received is refused. Order status, fulfilment, return status and payments are untouched;
 * nothing is refunded, and closing without restocking stays lawful.
 */
export async function restockReturn(
  db: Database,
  request: RestockReturnRequest
): Promise<RestockReturnResult> {
  if (!request.permissions.includes(ORDER_RETURN_RESTOCK_PERMISSION)) {
    throw new OrderRequestError('forbidden');
  }
  const lines = request.lines.map((line) => ({
    ...line,
    orderItemId: line.orderItemId.toLowerCase(),
  }));
  return db.transaction((tx) => restockInTransaction(tx, { ...request, lines }));
}
