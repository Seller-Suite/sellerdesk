import {
  applyStockMovement,
  assertFulfilmentStatusTransition,
  assertOrderStatusTransition,
  OrderDomainError,
  type OrderFulfilmentStatus,
  type OrderStatus,
  type StockLevel,
} from '@repo/contracts';
import { orderItems, orders, productVariants, stockMovements, type Database } from '@repo/database';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import {
  ORDER_DELIVER_PERMISSION,
  ORDER_MESSAGES,
  ORDER_PACK_PERMISSION,
  ORDER_PROCESS_PERMISSION,
  ORDER_RETURN_TO_ORIGIN_PERMISSION,
  ORDER_SHIP_PERMISSION,
  ORDER_UNPACK_PERMISSION,
  ORDER_STATUS_FIELD,
} from './constants';
import { OrderRequestError } from './errors';
import type {
  DeliverOrderRequest,
  DeliverOrderResult,
  PackOrderRequest,
  PackOrderResult,
  ProcessOrderRequest,
  ProcessOrderResult,
  ReturnToOriginRequest,
  ReturnToOriginResult,
  ShipOrderRequest,
  ShipOrderResult,
  Tx,
  UnpackOrderRequest,
  UnpackOrderResult,
} from './types';
import { authorizeOrderActor, lockVariantLevels, toMemberVisibleOrder } from './utils';

type OrderRow = typeof orders.$inferSelect;
type ItemRow = typeof orderItems.$inferSelect;
type MovementRow = typeof stockMovements.$inferSelect;
type FulfilmentRequest =
  | ShipOrderRequest
  | DeliverOrderRequest
  | ProcessOrderRequest
  | PackOrderRequest
  | UnpackOrderRequest
  | ReturnToOriginRequest;

/** What the stock ledger says about an order's lines: every line reserved only, or every line reserved then deducted. */
type LedgerState = 'reserved' | 'deducted';

/** One order's states after a move, with the message a refused move reports; an absent fulfilment status stays as it is, and `from` pins the order status the move requires. */
type FulfilmentMove = {
  from?: OrderStatus;
  status: OrderStatus;
  fulfilmentStatus?: OrderFulfilmentStatus;
  refusal: string;
};

/** Locks the order inside the workspace (a missing or other-workspace id is one not-found) and reads its lines in position order. */
export async function lockOrderWithItems(
  tx: Tx,
  request: FulfilmentRequest
): Promise<{ order: OrderRow; items: ItemRow[] }> {
  const { workspaceId, orderId } = request;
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
  // The sealed line count must match, otherwise the stock below would be computed from a partial order.
  if (items.length === 0 || items.length !== order.lineCount) {
    throw new Error('order_lines_inconsistent');
  }
  return { order, items };
}

/** Reads every stock movement recorded against the order's lines. */
export async function loadLineMovements(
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

/** Classifies one line: exactly one reserve of the line's variant and quantity, plus at most one deduct of the same; anything else is a data fault. When a return may have been restocked, one inspected restock of no more than the deduction is also valid, but only after a deduct. */
function classifyLine(item: ItemRow, movements: MovementRow[], allowRestock: boolean): LedgerState {
  const reserves = movements.filter((movement) => movement.kind === 'reserve');
  const deducts = movements.filter((movement) => movement.kind === 'deduct');
  const restocks = movements.filter((movement) => movement.kind === 'restock');
  const others = movements.filter(
    (movement) =>
      movement.kind !== 'reserve' &&
      movement.kind !== 'deduct' &&
      !(allowRestock && movement.kind === 'restock')
  );
  const [reserve] = reserves;
  const [deduct] = deducts;
  const [restock] = restocks;
  if (
    (restock &&
      (!deduct ||
        restocks.length > 1 ||
        !restock.inspected ||
        restock.quantity > deduct.quantity)) ||
    others.length > 0 ||
    reserves.length !== 1 ||
    deducts.length > 1 ||
    !movements.every((movement) => movement.variantId === item.variantId) ||
    reserve!.quantity !== item.quantity ||
    (deduct && deduct.quantity !== reserve!.quantity)
  ) {
    throw new Error('order_ledger_inconsistent');
  }
  return deduct ? 'deducted' : 'reserved';
}

/** Classifies the whole order; every line must agree, so a half-shipped ledger fails closed. Restock rows are accepted only when the caller says a return may have put goods back. */
export function classifyLedger(
  items: ItemRow[],
  movements: MovementRow[],
  allowRestock = false
): LedgerState {
  const states = new Set(
    items.map((item) =>
      classifyLine(
        item,
        movements.filter((movement) => movement.orderItemId === item.id),
        allowRestock
      )
    )
  );
  if (states.size !== 1) {
    throw new Error('order_ledger_inconsistent');
  }
  return [...states][0]!;
}

/** Enforces the version precondition of a state-reversing step: the first move needs exactly the expected version, a retry exactly that version plus one, and anything else is a stale conflict. */
function assertExpectedVersion(order: OrderRow, expectedVersion: number, replay: boolean): void {
  if (order.version !== (replay ? expectedVersion + 1 : expectedVersion)) {
    throw new OrderRequestError('version_conflict');
  }
}

/** Checks the move against the contract: the required order status, the fulfilment step (when it changes), then the order status step (when it changes) with the fulfilment it requires. */
function assertLegalMove(order: OrderRow, move: FulfilmentMove): void {
  const fulfilmentStatus = move.fulfilmentStatus ?? order.fulfilmentStatus;
  if (move.from && order.status !== move.from) {
    throw new OrderRequestError('validation_failed', { [ORDER_STATUS_FIELD]: move.refusal });
  }
  try {
    if (move.fulfilmentStatus) {
      assertFulfilmentStatusTransition(
        {
          status: order.status,
          fulfilmentStatus: order.fulfilmentStatus,
          returnStatus: order.returnStatus,
        },
        move.fulfilmentStatus
      );
    }
    if (move.status !== order.status) {
      assertOrderStatusTransition(
        { status: order.status, fulfilmentStatus, returnStatus: order.returnStatus },
        move.status
      );
    }
  } catch (error) {
    if (error instanceof OrderDomainError) {
      throw new OrderRequestError('validation_failed', { [ORDER_STATUS_FIELD]: move.refusal });
    }
    throw error;
  }
}

/** Moves the order's status (and fulfilment, when the move changes it) in one UPDATE, guarded on both prior values so a concurrent change is never overwritten. */
async function applyMove(tx: Tx, order: OrderRow, move: FulfilmentMove): Promise<OrderRow> {
  const [moved] = await tx
    .update(orders)
    .set({
      status: move.status,
      fulfilmentStatus: move.fulfilmentStatus ?? order.fulfilmentStatus,
      version: sql`${orders.version} + 1`,
      updatedAt: sql`now()`,
    })
    .where(
      and(
        eq(orders.workspaceId, order.workspaceId),
        eq(orders.id, order.id),
        eq(orders.status, order.status),
        eq(orders.fulfilmentStatus, order.fulfilmentStatus)
      )
    )
    .returning();
  if (!moved) {
    throw new Error('order_state_changed');
  }
  return moved;
}

/** Deducts each line's reservation from the locked levels through the contract rules, covering exactly the recorded reserve quantity. */
function deductLines(
  orderId: string,
  items: ItemRow[],
  movements: MovementRow[],
  levels: Map<string, StockLevel>
): { orderItemId: string; variantId: string; quantity: number }[] {
  const deductions: { orderItemId: string; variantId: string; quantity: number }[] = [];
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
        kind: 'deduct',
      });
      levels.set(item.variantId, result.level);
    } catch (error) {
      // The reserved count cannot cover the recorded reservation, so stock is corrupt; nothing is deducted.
      if (error instanceof OrderDomainError) {
        throw new Error('order_stock_corrupt');
      }
      throw error;
    }
    deductions.push({
      orderItemId: item.id,
      variantId: item.variantId,
      quantity: reserve.quantity,
    });
  }
  return deductions;
}

/** Writes the deduction rows and lowers on-hand and reserved of each locked variant by its deducted total, bumping its version. */
async function recordDeductions(
  tx: Tx,
  request: ShipOrderRequest,
  variantIds: string[],
  before: Map<string, StockLevel>,
  after: Map<string, StockLevel>,
  deductions: { orderItemId: string; variantId: string; quantity: number }[]
): Promise<void> {
  const { workspaceId, memberId } = request;
  await tx.insert(stockMovements).values(
    deductions.map((deduction) => ({
      workspaceId,
      variantId: deduction.variantId,
      orderItemId: deduction.orderItemId,
      kind: 'deduct' as const,
      quantity: deduction.quantity,
      createdByMemberId: memberId,
    }))
  );
  for (const variantId of variantIds) {
    const deducted = before.get(variantId)!.onHand - after.get(variantId)!.onHand;
    const updated = await tx
      .update(productVariants)
      .set({
        onHand: sql`${productVariants.onHand} - ${deducted}`,
        reserved: sql`${productVariants.reserved} - ${deducted}`,
        version: sql`${productVariants.version} + 1`,
        updatedAt: sql`now()`,
      })
      .where(and(eq(productVariants.workspaceId, workspaceId), eq(productVariants.id, variantId)))
      .returning({ id: productVariants.id });
    if (updated.length !== 1) {
      throw new Error('order_stock_corrupt');
    }
  }
}

/** The confirmed order becomes processing; fulfilment stays as it is. */
const PROCESS_MOVE: FulfilmentMove = {
  from: 'confirmed',
  status: 'processing',
  refusal: ORDER_MESSAGES.ORDER_NOT_PROCESSABLE,
};

/** The processing, unfulfilled order becomes packed; the order status stays processing. */
const PACK_MOVE: FulfilmentMove = {
  from: 'processing',
  status: 'processing',
  fulfilmentStatus: 'packed',
  refusal: ORDER_MESSAGES.ORDER_NOT_PACKABLE,
};

/** The processing, packed order becomes shipped; the same fulfilment step is the only one the contract allows into shipped. */
const SHIP_MOVE: FulfilmentMove = {
  status: 'shipped',
  fulfilmentStatus: 'shipped',
  refusal: ORDER_MESSAGES.ORDER_NOT_SHIPPABLE,
};

/** The shipped order becomes delivered together with its fulfilment. */
const DELIVER_MOVE: FulfilmentMove = {
  status: 'delivered',
  fulfilmentStatus: 'delivered',
  refusal: ORDER_MESSAGES.ORDER_NOT_DELIVERABLE,
};

/** The processing, packed order goes back to unfulfilled; the order status stays processing. */
const UNPACK_MOVE: FulfilmentMove = {
  from: 'processing',
  status: 'processing',
  fulfilmentStatus: 'unfulfilled',
  refusal: ORDER_MESSAGES.ORDER_NOT_UNPACKABLE,
};

/** The shipped parcel is marked returned to origin; the order status stays shipped and nothing else changes. */
const RETURN_TO_ORIGIN_MOVE: FulfilmentMove = {
  from: 'shipped',
  status: 'shipped',
  fulfilmentStatus: 'rto',
  refusal: ORDER_MESSAGES.ORDER_NOT_RETURNABLE_TO_ORIGIN,
};

/** Authorises the actor, locks the order and moves a confirmed one to processing, verifying the reserved ledger and writing no stock. */
async function processInTransaction(
  tx: Tx,
  request: ProcessOrderRequest
): Promise<ProcessOrderResult> {
  const canReadInbox = await authorizeOrderActor(tx, request, ORDER_PROCESS_PERMISSION);
  const { order, items } = await lockOrderWithItems(tx, request);
  const movements = await loadLineMovements(tx, request.workspaceId, items);

  // A replay is a processing order that has not been fulfilled further, still backed by an open reservation.
  if (
    order.status === 'processing' &&
    (order.fulfilmentStatus === 'unfulfilled' || order.fulfilmentStatus === 'packed')
  ) {
    if (classifyLedger(items, movements) !== 'reserved') {
      throw new Error('order_ledger_inconsistent');
    }
    return {
      order: toMemberVisibleOrder(order, items, request.permissions, canReadInbox),
      replayed: true,
    };
  }
  assertLegalMove(order, PROCESS_MOVE);
  if (classifyLedger(items, movements) !== 'reserved') {
    throw new Error('order_ledger_inconsistent');
  }
  const processing = await applyMove(tx, order, PROCESS_MOVE);
  return {
    order: toMemberVisibleOrder(processing, items, request.permissions, canReadInbox),
    replayed: false,
  };
}

/** Fails closed unless each locked variant's reserved count covers the open reservations this order's lines hold on it. */
function assertReservationsCovered(
  items: ItemRow[],
  movements: MovementRow[],
  levels: Map<string, StockLevel>
): void {
  const held = new Map<string, number>();
  for (const movement of movements) {
    held.set(movement.variantId, (held.get(movement.variantId) ?? 0) + movement.quantity);
  }
  for (const item of items) {
    const level = levels.get(item.variantId);
    if (!level || level.reserved < (held.get(item.variantId) ?? 0)) {
      throw new Error('order_stock_corrupt');
    }
  }
}

/** Authorises the actor, locks the order, then its products and variants (to verify, not change, their counts), and moves a processing order's fulfilment to packed. */
async function packInTransaction(tx: Tx, request: PackOrderRequest): Promise<PackOrderResult> {
  const canReadInbox = await authorizeOrderActor(tx, request, ORDER_PACK_PERMISSION);
  const { order, items } = await lockOrderWithItems(tx, request);
  const movements = await loadLineMovements(tx, request.workspaceId, items);

  // A replay is only the exact target state one version after the one the caller saw, still backed by an open reservation.
  if (order.status === 'processing' && order.fulfilmentStatus === 'packed') {
    assertExpectedVersion(order, request.expectedVersion, true);
    if (classifyLedger(items, movements) !== 'reserved') {
      throw new Error('order_ledger_inconsistent');
    }
    return {
      order: toMemberVisibleOrder(order, items, request.permissions, canReadInbox),
      replayed: true,
    };
  }
  assertExpectedVersion(order, request.expectedVersion, false);
  assertLegalMove(order, PACK_MOVE);
  if (classifyLedger(items, movements) !== 'reserved') {
    throw new Error('order_ledger_inconsistent');
  }
  const variantIds = [...new Set(items.map((item) => item.variantId))].sort();
  const { levels } = await lockVariantLevels(tx, request.workspaceId, variantIds);
  assertReservationsCovered(items, movements, levels);
  const packed = await applyMove(tx, order, PACK_MOVE);
  return {
    order: toMemberVisibleOrder(packed, items, request.permissions, canReadInbox),
    replayed: false,
  };
}

/** Authorises the actor, locks the order, then its products and variants, deducts the reservations and moves the order to shipped, all in the caller's transaction. */
async function shipInTransaction(tx: Tx, request: ShipOrderRequest): Promise<ShipOrderResult> {
  const canReadInbox = await authorizeOrderActor(tx, request, ORDER_SHIP_PERMISSION);
  const { order, items } = await lockOrderWithItems(tx, request);
  const movements = await loadLineMovements(tx, request.workspaceId, items);

  // A replay is only the exact target state, and it must still be backed by a deducted ledger.
  if (order.status === 'shipped' && order.fulfilmentStatus === 'shipped') {
    if (classifyLedger(items, movements) !== 'deducted') {
      throw new Error('order_ledger_inconsistent');
    }
    return {
      order: toMemberVisibleOrder(order, items, request.permissions, canReadInbox),
      replayed: true,
    };
  }
  assertLegalMove(order, SHIP_MOVE);
  if (classifyLedger(items, movements) !== 'reserved') {
    throw new Error('order_ledger_inconsistent');
  }

  const variantIds = [...new Set(items.map((item) => item.variantId))].sort();
  const { levels } = await lockVariantLevels(tx, request.workspaceId, variantIds);
  const before = new Map(levels);
  const deductions = deductLines(order.id, items, movements, levels);
  await recordDeductions(tx, request, variantIds, before, levels, deductions);
  const shipped = await applyMove(tx, order, SHIP_MOVE);
  return {
    order: toMemberVisibleOrder(shipped, items, request.permissions, canReadInbox),
    replayed: false,
  };
}

/** Authorises the actor, locks the order and moves a shipped one to delivered, verifying the deducted ledger and writing no stock. */
async function deliverInTransaction(
  tx: Tx,
  request: DeliverOrderRequest
): Promise<DeliverOrderResult> {
  const canReadInbox = await authorizeOrderActor(tx, request, ORDER_DELIVER_PERMISSION);
  const { order, items } = await lockOrderWithItems(tx, request);
  const movements = await loadLineMovements(tx, request.workspaceId, items);

  if (order.status === 'delivered' && order.fulfilmentStatus === 'delivered') {
    if (classifyLedger(items, movements, true) !== 'deducted') {
      throw new Error('order_ledger_inconsistent');
    }
    return {
      order: toMemberVisibleOrder(order, items, request.permissions, canReadInbox),
      replayed: true,
    };
  }
  assertLegalMove(order, DELIVER_MOVE);
  if (classifyLedger(items, movements) !== 'deducted') {
    throw new Error('order_ledger_inconsistent');
  }
  const delivered = await applyMove(tx, order, DELIVER_MOVE);
  return {
    order: toMemberVisibleOrder(delivered, items, request.permissions, canReadInbox),
    replayed: false,
  };
}

/** Authorises the actor, locks the order and moves a packed one back to unfulfilled, verifying the reserved ledger and writing no stock. */
async function unpackInTransaction(
  tx: Tx,
  request: UnpackOrderRequest
): Promise<UnpackOrderResult> {
  const canReadInbox = await authorizeOrderActor(tx, request, ORDER_UNPACK_PERMISSION);
  const { order, items } = await lockOrderWithItems(tx, request);
  const movements = await loadLineMovements(tx, request.workspaceId, items);

  // A replay is only the exact target state one version after the one the caller saw, still backed by an open reservation.
  if (order.status === 'processing' && order.fulfilmentStatus === 'unfulfilled') {
    assertExpectedVersion(order, request.expectedVersion, true);
    if (classifyLedger(items, movements) !== 'reserved') {
      throw new Error('order_ledger_inconsistent');
    }
    return {
      order: toMemberVisibleOrder(order, items, request.permissions, canReadInbox),
      replayed: true,
    };
  }
  assertExpectedVersion(order, request.expectedVersion, false);
  assertLegalMove(order, UNPACK_MOVE);
  if (classifyLedger(items, movements) !== 'reserved') {
    throw new Error('order_ledger_inconsistent');
  }
  const unpacked = await applyMove(tx, order, UNPACK_MOVE);
  return {
    order: toMemberVisibleOrder(unpacked, items, request.permissions, canReadInbox),
    replayed: false,
  };
}

/** Authorises the actor, locks the order and marks a shipped parcel returned to origin, verifying the deducted ledger and writing no stock. */
async function returnToOriginInTransaction(
  tx: Tx,
  request: ReturnToOriginRequest
): Promise<ReturnToOriginResult> {
  const canReadInbox = await authorizeOrderActor(tx, request, ORDER_RETURN_TO_ORIGIN_PERMISSION);
  const { order, items } = await lockOrderWithItems(tx, request);
  const movements = await loadLineMovements(tx, request.workspaceId, items);

  // A replay is only the exact target state, and the deducted stock must still be recorded as deducted.
  if (order.status === 'shipped' && order.fulfilmentStatus === 'rto') {
    if (classifyLedger(items, movements, true) !== 'deducted') {
      throw new Error('order_ledger_inconsistent');
    }
    return {
      order: toMemberVisibleOrder(order, items, request.permissions, canReadInbox),
      replayed: true,
    };
  }
  assertLegalMove(order, RETURN_TO_ORIGIN_MOVE);
  if (classifyLedger(items, movements) !== 'deducted') {
    throw new Error('order_ledger_inconsistent');
  }
  const returned = await applyMove(tx, order, RETURN_TO_ORIGIN_MOVE);
  return {
    order: toMemberVisibleOrder(returned, items, request.permissions, canReadInbox),
    replayed: false,
  };
}

/**
 * Moves a confirmed order to processing in one transaction. Before any order is read the acting member is
 * re-checked and share-locked (active member, active workspace, stored role grants the permission), on replay
 * as well. It then checks the same workspace scope and ledger as shipping, requires every line to hold its
 * open reservation, and moves no stock and no fulfilment status. Processing a processing order replays it; any other state is refused. Payments are
 * untouched and no provider is called.
 */
export async function processOrder(
  db: Database,
  request: ProcessOrderRequest
): Promise<ProcessOrderResult> {
  if (!request.permissions.includes(ORDER_PROCESS_PERMISSION)) {
    throw new OrderRequestError('forbidden');
  }
  return db.transaction((tx) => processInTransaction(tx, request));
}

/**
 * Packs a processing, unfulfilled order in one transaction: fulfilment moves to packed and the order stays
 * processing. It re-checks and share-locks the acting member first, checks the same workspace scope and
 * open-reservation ledger as the other steps, locks the order and then its products (shared) and variants in
 * sorted id order only to verify their reserved counts cover the reservations, and writes no stock movement and no variant change. Packing a packed order replays it; any
 * other state is refused. The caller must send the order version it last saw: the first move needs exactly that
 * version, a replay only the packed state at that version plus one, and anything else is a 409 version
 * conflict that writes nothing. Payments are untouched and no courier or provider is called.
 */
export async function packOrder(db: Database, request: PackOrderRequest): Promise<PackOrderResult> {
  if (!request.permissions.includes(ORDER_PACK_PERMISSION)) {
    throw new OrderRequestError('forbidden');
  }
  return db.transaction((tx) => packInTransaction(tx, request));
}

/**
 * Ships a processing, packed order and deducts the stock it reserved in one transaction (stock is deducted
 * when the order ships). The acting member is re-checked and share-locked first (active member, active
 * workspace, stored role grants the permission), the order is found only inside that workspace and locked
 * next, then its products (shared) and variants in sorted id order. Each line gets one immutable
 * deduct row equal to its recorded reserve, and on-hand and reserved fall by that quantity; status and
 * fulfilment move together in one guarded update. Shipping a shipped order replays it; any other state is
 * refused, and a ledger or stock count that disagrees with the order fails closed without writing. Payments
 * are never read or written, and no courier or provider is called.
 */
export async function shipOrder(db: Database, request: ShipOrderRequest): Promise<ShipOrderResult> {
  if (!request.permissions.includes(ORDER_SHIP_PERMISSION)) {
    throw new OrderRequestError('forbidden');
  }
  return db.transaction((tx) => shipInTransaction(tx, request));
}

/**
 * Marks a shipped order delivered in one transaction. It re-checks the actor, workspace scope and
 * ledger as shipping but moves no stock: the deduction already happened when the order shipped. Status and
 * fulfilment move together; delivering a delivered order replays it, and an RTO, unshipped or any other
 * state is refused. Payments are untouched and no refund or return is created.
 */
export async function deliverOrder(
  db: Database,
  request: DeliverOrderRequest
): Promise<DeliverOrderResult> {
  if (!request.permissions.includes(ORDER_DELIVER_PERMISSION)) {
    throw new OrderRequestError('forbidden');
  }
  return db.transaction((tx) => deliverInTransaction(tx, request));
}

/**
 * Moves a packed, processing order back to unfulfilled in one transaction; the order stays processing. The
 * acting member is re-checked and share-locked first, the order is found only inside the workspace and
 * locked, and every line must still hold exactly its open reservation. No stock moves and no variant row
 * is locked or written. Unpacking an unpacked processing order replays it; a confirmed, shipped or any
 * other order is refused. The caller must send the order version it last saw: the first move needs exactly that
 * version, a replay only the unpacked state at that version plus one, and anything else is a 409 version
 * conflict that writes nothing, so a delayed retry cannot undo a later pack. Payments are untouched.
 */
export async function unpackOrder(
  db: Database,
  request: UnpackOrderRequest
): Promise<UnpackOrderResult> {
  if (!request.permissions.includes(ORDER_UNPACK_PERMISSION)) {
    throw new OrderRequestError('forbidden');
  }
  return db.transaction((tx) => unpackInTransaction(tx, request));
}

/**
 * Marks a shipped parcel returned to origin in one transaction: fulfilment moves to rto and the order stays
 * shipped. The acting member is re-checked and share-locked first, the order is found only inside the
 * workspace and locked, and every line must hold its reservation and exactly one deduction. Nothing is
 * restocked, refunded or released and no return record is created; the deducted stock stays deducted until
 * a later inspected restock. Marking an rto order replays it; an unshipped, delivered, cancelled or any
 * other order is refused. Payments are untouched.
 */
export async function returnOrderToOrigin(
  db: Database,
  request: ReturnToOriginRequest
): Promise<ReturnToOriginResult> {
  if (!request.permissions.includes(ORDER_RETURN_TO_ORIGIN_PERMISSION)) {
    throw new OrderRequestError('forbidden');
  }
  return db.transaction((tx) => returnToOriginInTransaction(tx, request));
}
