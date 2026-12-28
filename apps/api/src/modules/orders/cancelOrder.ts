import {
  applyStockMovement,
  assertOrderStatusTransition,
  OrderDomainError,
  type StockLevel,
} from '@repo/contracts';
import { orderItems, orders, productVariants, stockMovements, type Database } from '@repo/database';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import { ORDER_CANCEL_PERMISSION, ORDER_MESSAGES, ORDER_STATUS_FIELD } from './constants';
import { OrderRequestError } from './errors';
import type { CancelOrderRequest, CancelOrderResult, Tx } from './types';
import { authorizeOrderActor, lockVariantLevels, toMemberVisibleOrder } from './utils';

type OrderRow = typeof orders.$inferSelect;
type ItemRow = typeof orderItems.$inferSelect;
type MovementRow = typeof stockMovements.$inferSelect;

/** What the stock ledger says about an order: nothing held, every line reserved, or every reservation released. */
type LedgerState = 'unreserved' | 'reserved' | 'released';

/** Builds the response for an order row, hiding the linked conversation from a member who cannot read the inbox. */
function toCancelResult(
  order: OrderRow,
  items: ItemRow[],
  request: CancelOrderRequest,
  canReadInbox: boolean,
  replayed: boolean
): CancelOrderResult {
  return {
    order: toMemberVisibleOrder(order, items, request.permissions, canReadInbox),
    replayed,
  };
}

/** Reads every stock movement recorded against the order's lines. */
async function loadLineMovements(
  tx: Tx,
  workspaceId: string,
  items: ItemRow[]
): Promise<MovementRow[]> {
  return tx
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
}

/** Classifies one line from its movements; any shape other than none, reserve, or reserve then release, or a quantity that differs from the line, is a data fault. */
function classifyLine(item: ItemRow, movements: MovementRow[]): LedgerState {
  const reserves = movements.filter((movement) => movement.kind === 'reserve');
  const releases = movements.filter((movement) => movement.kind === 'release');
  const others = movements.filter(
    (movement) => movement.kind !== 'reserve' && movement.kind !== 'release'
  );
  const sameVariant = movements.every((movement) => movement.variantId === item.variantId);
  const [reserve] = reserves;
  const [release] = releases;
  if (
    others.length > 0 ||
    !sameVariant ||
    reserves.length > 1 ||
    releases.length > 1 ||
    (release && !reserve) ||
    (reserve && reserve.quantity !== item.quantity)
  ) {
    throw new Error('order_ledger_inconsistent');
  }
  if (release && reserve) {
    if (release.quantity !== reserve.quantity) {
      throw new Error('order_ledger_inconsistent');
    }
    return 'released';
  }
  return reserve ? 'reserved' : 'unreserved';
}

/** Classifies the whole order; the lines must all agree, so a half-reserved order fails closed. */
function classifyLedger(items: ItemRow[], movements: MovementRow[]): LedgerState {
  const states = new Set(
    items.map((item) =>
      classifyLine(
        item,
        movements.filter((movement) => movement.orderItemId === item.id)
      )
    )
  );
  if (states.size !== 1) {
    throw new Error('order_ledger_inconsistent');
  }
  return [...states][0]!;
}

/** Releases each line's reservation from the locked levels through the contract rules, covering exactly the recorded reserve quantity. */
function releaseLines(
  orderId: string,
  items: ItemRow[],
  movements: MovementRow[],
  levels: Map<string, StockLevel>
): { orderItemId: string; variantId: string; quantity: number }[] {
  const releases: { orderItemId: string; variantId: string; quantity: number }[] = [];
  for (const item of items) {
    const reserve = movements.find(
      (movement) => movement.orderItemId === item.id && movement.kind === 'reserve'
    )!;
    const reserved = {
      orderId,
      lineId: item.id,
      kind: 'reserve',
      quantity: reserve.quantity,
    } as const;
    try {
      const result = applyStockMovement(levels.get(item.variantId)!, [reserved], {
        ...reserved,
        kind: 'release',
      });
      levels.set(item.variantId, result.level);
    } catch (error) {
      // The reserved count cannot cover the recorded reservation, so stock is corrupt; nothing is released.
      if (error instanceof OrderDomainError) {
        throw new Error('order_stock_corrupt');
      }
      throw error;
    }
    releases.push({
      orderItemId: item.id,
      variantId: item.variantId,
      quantity: reserve.quantity,
    });
  }
  return releases;
}

/** Authorises the actor, locks the order, then (when stock is held) its products and variants, releases the reservations and moves the order to cancelled. */
async function cancelInTransaction(
  tx: Tx,
  request: CancelOrderRequest
): Promise<CancelOrderResult> {
  const { workspaceId, orderId, memberId } = request;
  const canReadInbox = await authorizeOrderActor(tx, request, ORDER_CANCEL_PERMISSION);
  const [order] = await tx
    .select()
    .from(orders)
    .where(and(eq(orders.workspaceId, workspaceId), eq(orders.id, orderId)))
    .for('update');
  if (!order) {
    throw new OrderRequestError('not_found');
  }
  const items = await tx
    .select()
    .from(orderItems)
    .where(and(eq(orderItems.workspaceId, workspaceId), eq(orderItems.orderId, order.id)))
    .orderBy(asc(orderItems.position));

  if (order.status === 'cancelled') {
    const state = classifyLedger(items, await loadLineMovements(tx, workspaceId, items));
    if (state === 'reserved') {
      throw new Error('order_ledger_inconsistent');
    }
    return toCancelResult(order, items, request, canReadInbox, true);
  }
  try {
    assertOrderStatusTransition(
      {
        status: order.status,
        fulfilmentStatus: order.fulfilmentStatus,
        returnStatus: order.returnStatus,
      },
      'cancelled'
    );
  } catch (error) {
    if (error instanceof OrderDomainError) {
      throw new OrderRequestError('validation_failed', {
        [ORDER_STATUS_FIELD]: ORDER_MESSAGES.ORDER_NOT_CANCELLABLE,
      });
    }
    throw error;
  }

  const movements = await loadLineMovements(tx, workspaceId, items);
  const state = classifyLedger(items, movements);
  // A new order holds no stock; every later pre-dispatch status must hold a reservation on every line.
  if ((order.status === 'new') !== (state === 'unreserved') || state === 'released') {
    throw new Error('order_ledger_inconsistent');
  }

  if (state === 'reserved') {
    const variantIds = [...new Set(items.map((item) => item.variantId))].sort();
    const { levels } = await lockVariantLevels(tx, workspaceId, variantIds);
    const before = new Map(levels);
    const releases = releaseLines(order.id, items, movements, levels);
    await tx.insert(stockMovements).values(
      releases.map((release) => ({
        workspaceId,
        variantId: release.variantId,
        orderItemId: release.orderItemId,
        kind: 'release' as const,
        quantity: release.quantity,
        createdByMemberId: memberId,
      }))
    );
    for (const variantId of variantIds) {
      const releasedQuantity = before.get(variantId)!.reserved - levels.get(variantId)!.reserved;
      await tx
        .update(productVariants)
        .set({
          reserved: sql`${productVariants.reserved} - ${releasedQuantity}`,
          version: sql`${productVariants.version} + 1`,
          updatedAt: sql`now()`,
        })
        .where(
          and(eq(productVariants.workspaceId, workspaceId), eq(productVariants.id, variantId))
        );
    }
  }

  const [cancelled] = await tx
    .update(orders)
    .set({ status: 'cancelled', version: sql`${orders.version} + 1`, updatedAt: sql`now()` })
    .where(
      and(
        eq(orders.workspaceId, workspaceId),
        eq(orders.id, order.id),
        eq(orders.status, order.status)
      )
    )
    .returning();
  if (!cancelled) {
    throw new Error('order_state_changed');
  }
  return toCancelResult(cancelled, items, request, canReadInbox, false);
}

/**
 * Cancels a pre-dispatch order and releases the stock it holds in one transaction. Before any order is read
 * the acting member is re-checked and share-locked (active member, active workspace, stored role grants the
 * permission), on replay as well. The order is found only inside the validated workspace (a missing or
 * other-workspace id is the same not-found) and locked next, then its products (shared) and variants in id order. A new order holds no stock, so nothing is released; a confirmed or
 * processing order gets one immutable release per line, covering exactly the recorded reservation. Payment
 * state and the payment ledger are never touched: money received is refunded later through the ledger.
 * Cancelling a cancelled order replays it; shipped, delivered, returned or packed orders are refused, and a
 * ledger or stock count that disagrees with the order fails closed without writing.
 */
export async function cancelOrder(
  db: Database,
  request: CancelOrderRequest
): Promise<CancelOrderResult> {
  if (!request.permissions.includes(ORDER_CANCEL_PERMISSION)) {
    throw new OrderRequestError('forbidden');
  }
  return db.transaction((tx) => cancelInTransaction(tx, request));
}
