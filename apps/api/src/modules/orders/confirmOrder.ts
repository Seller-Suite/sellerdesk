import {
  applyStockMovement,
  assertOrderStatusTransition,
  isWorkspaceRole,
  OrderDomainError,
  roleHasPermission,
  toPublicOrder,
  WorkspaceStatus,
  type StockLevel,
  type StockMovement,
} from '@repo/contracts';
import {
  orderItems,
  orders,
  productVariants,
  products,
  stockMovements,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';

import { ORDER_CONFIRM_PERMISSION, ORDER_MESSAGES, ORDER_STATUS_FIELD } from './constants';
import { OrderRequestError } from './errors';
import type { ConfirmOrderRequest, ConfirmOrderResult } from './types';
import { toOrderRecord } from './utils';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
type OrderRow = typeof orders.$inferSelect;
type ItemRow = typeof orderItems.$inferSelect;

const actorIdSchema = z.uuid();

/**
 * Confirms, inside the open transaction and before any order is read, that the acting member is still an
 * active member of this active workspace and that their stored role grants the confirm permission. The
 * member row is share-locked until the transaction ends, so a concurrent removal waits for this write.
 * Returns whether the stored role may read the inbox, which the request's own claim can only narrow.
 */
async function authorizeActor(tx: Tx, request: ConfirmOrderRequest): Promise<boolean> {
  const { workspaceId, memberId } = request;
  if (!actorIdSchema.safeParse(workspaceId).success || !actorIdSchema.safeParse(memberId).success) {
    throw new OrderRequestError('forbidden');
  }
  const [member] = await tx
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspaceId),
        eq(workspaceMembers.id, memberId),
        isNull(workspaceMembers.removedAt),
        eq(workspaces.status, WorkspaceStatus.ACTIVE)
      )
    )
    .for('share', { of: workspaceMembers });
  if (!member || !isWorkspaceRole(member.role)) {
    throw new OrderRequestError('forbidden');
  }
  if (!roleHasPermission(member.role, ORDER_CONFIRM_PERMISSION)) {
    throw new OrderRequestError('forbidden');
  }
  return roleHasPermission(member.role, 'inbox.read');
}

/** Builds the response for an order row, hiding the linked conversation from a member who cannot read the inbox. */
function toConfirmResult(
  order: OrderRow,
  items: ItemRow[],
  request: ConfirmOrderRequest,
  canReadInbox: boolean,
  replayed: boolean
): ConfirmOrderResult {
  const publicOrder = toPublicOrder(toOrderRecord(order, items));
  return {
    order: {
      ...publicOrder,
      conversationId:
        canReadInbox && request.permissions.includes('inbox.read')
          ? publicOrder.conversationId
          : null,
    },
    replayed,
  };
}

/** Sums the ordered quantity per variant, so two lines of one variant are checked against stock together. */
function sumQuantityByVariant(items: ItemRow[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const item of items) {
    totals.set(item.variantId, (totals.get(item.variantId) ?? 0) + item.quantity);
  }
  return totals;
}

/** Fails closed unless every line of an already confirmed order holds exactly one reservation of its variant and quantity; a gap is a data fault, not a retry. */
async function assertReservationsRecorded(
  tx: Tx,
  workspaceId: string,
  items: ItemRow[]
): Promise<void> {
  const recorded = await tx
    .select({
      orderItemId: stockMovements.orderItemId,
      variantId: stockMovements.variantId,
      quantity: stockMovements.quantity,
    })
    .from(stockMovements)
    .where(
      and(
        eq(stockMovements.workspaceId, workspaceId),
        eq(stockMovements.kind, 'reserve'),
        inArray(
          stockMovements.orderItemId,
          items.map((item) => item.id)
        )
      )
    );
  const byLine = new Map(recorded.map((row) => [row.orderItemId, row]));
  const matches =
    recorded.length === items.length &&
    items.every((item) => {
      const row = byLine.get(item.id);
      return row?.variantId === item.variantId && row.quantity === item.quantity;
    });
  if (!matches) {
    throw new Error('order_reservation_missing');
  }
}

type LockedVariants = {
  levels: Map<string, StockLevel>;
  /** Variant ids that are archived, or whose product is archived, at the moment of confirmation. */
  unavailable: Set<string>;
};

/**
 * Locks the products of the variants `FOR SHARE` in id order and returns their status as of the lock.
 * A share lock lets confirmations run in parallel but blocks a concurrent product update until this
 * transaction ends, so a product archived before the lock is seen and one archived after it waits.
 */
async function lockProductStatuses(
  tx: Tx,
  workspaceId: string,
  variantIds: string[]
): Promise<Map<string, string>> {
  const owners = await tx
    .selectDistinct({ productId: productVariants.productId })
    .from(productVariants)
    .where(
      and(eq(productVariants.workspaceId, workspaceId), inArray(productVariants.id, variantIds))
    );
  if (owners.length === 0) {
    return new Map();
  }
  const rows = await tx
    .select({ id: products.id, status: products.status })
    .from(products)
    .where(
      and(
        eq(products.workspaceId, workspaceId),
        inArray(
          products.id,
          owners.map((owner) => owner.productId)
        )
      )
    )
    .orderBy(asc(products.id))
    .for('share');
  return new Map(rows.map((row) => [row.id, row.status]));
}

/**
 * Locks the products first (parent before child, in id order) and then the variants in id order, so
 * concurrent confirmations take shared rows in one sequence and cannot deadlock, and a product cannot
 * be archived between the status check and the reservation.
 */
async function lockVariantLevels(
  tx: Tx,
  workspaceId: string,
  variantIds: string[]
): Promise<LockedVariants> {
  const productStatuses = await lockProductStatuses(tx, workspaceId, variantIds);
  const rows = await tx
    .select({
      id: productVariants.id,
      productId: productVariants.productId,
      onHand: productVariants.onHand,
      reserved: productVariants.reserved,
      variantStatus: productVariants.status,
    })
    .from(productVariants)
    .where(
      and(eq(productVariants.workspaceId, workspaceId), inArray(productVariants.id, variantIds))
    )
    .orderBy(asc(productVariants.id))
    .for('update');
  if (rows.length !== variantIds.length) {
    throw new Error('order_variant_missing');
  }
  if (rows.some((row) => !productStatuses.has(row.productId))) {
    throw new Error('order_product_changed');
  }
  return {
    levels: new Map(rows.map((row) => [row.id, { onHand: row.onHand, reserved: row.reserved }])),
    unavailable: new Set(
      rows
        .filter(
          (row) => row.variantStatus !== 'active' || productStatuses.get(row.productId) !== 'active'
        )
        .map((row) => row.id)
    ),
  };
}

/** Refuses the confirmation, naming each line whose variant or product was archived after the order was placed. */
function assertVariantsAvailable(items: ItemRow[], unavailable: Set<string>): void {
  const fields: Record<string, string> = {};
  for (const item of items) {
    if (unavailable.has(item.variantId)) {
      fields[`lines.${item.position - 1}.variantId`] = ORDER_MESSAGES.VARIANT_UNAVAILABLE;
    }
  }
  if (Object.keys(fields).length > 0) {
    throw new OrderRequestError('validation_failed', fields);
  }
}

/** Refuses the whole confirmation, naming every line whose variant lacks unreserved stock for the combined quantity. */
function assertStockAvailable(
  items: ItemRow[],
  levels: Map<string, StockLevel>,
  requested: Map<string, number>
): void {
  const fields: Record<string, string> = {};
  for (const item of items) {
    const level = levels.get(item.variantId)!;
    if (requested.get(item.variantId)! > level.onHand - level.reserved) {
      fields[`lines.${item.position - 1}.quantity`] = ORDER_MESSAGES.INSUFFICIENT_STOCK;
    }
  }
  if (Object.keys(fields).length > 0) {
    throw new OrderRequestError('validation_failed', fields);
  }
}

/** Applies one reserve per line to the locked levels through the contract rules; returns the movements to record. */
function reserveLines(
  orderId: string,
  items: ItemRow[],
  levels: Map<string, StockLevel>
): StockMovement[] {
  const recorded: StockMovement[] = [];
  for (const item of items) {
    const movement: StockMovement = {
      orderId,
      lineId: item.id,
      kind: 'reserve',
      quantity: item.quantity,
    };
    const result = applyStockMovement(levels.get(item.variantId)!, [], movement);
    levels.set(item.variantId, result.level);
    recorded.push(movement);
  }
  return recorded;
}

/** Authorises the actor, locks the order, then its products and variants, checks state and stock, writes the reservations and moves the order to confirmed. */
async function confirmInTransaction(
  tx: Tx,
  request: ConfirmOrderRequest
): Promise<ConfirmOrderResult> {
  const { workspaceId, orderId, memberId } = request;
  const canReadInbox = await authorizeActor(tx, request);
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

  if (order.status === 'confirmed') {
    await assertReservationsRecorded(tx, workspaceId, items);
    return toConfirmResult(order, items, request, canReadInbox, true);
  }
  try {
    assertOrderStatusTransition(
      {
        status: order.status,
        fulfilmentStatus: order.fulfilmentStatus,
        returnStatus: order.returnStatus,
      },
      'confirmed'
    );
  } catch (error) {
    if (error instanceof OrderDomainError) {
      throw new OrderRequestError('validation_failed', {
        [ORDER_STATUS_FIELD]: ORDER_MESSAGES.ORDER_NOT_CONFIRMABLE,
      });
    }
    throw error;
  }

  const requested = sumQuantityByVariant(items);
  const variantIds = [...requested.keys()].sort();
  const { levels, unavailable } = await lockVariantLevels(tx, workspaceId, variantIds);
  assertVariantsAvailable(items, unavailable);
  const before = new Map(levels);
  assertStockAvailable(items, levels, requested);
  const reservations = reserveLines(order.id, items, levels);

  const itemsById = new Map(items.map((item) => [item.id, item]));
  await tx.insert(stockMovements).values(
    reservations.map((movement) => {
      const item = itemsById.get(movement.lineId)!;
      return {
        workspaceId,
        variantId: item.variantId,
        orderItemId: item.id,
        kind: movement.kind,
        quantity: movement.quantity,
        createdByMemberId: memberId,
      };
    })
  );
  for (const variantId of variantIds) {
    const reservedDelta = levels.get(variantId)!.reserved - before.get(variantId)!.reserved;
    await tx
      .update(productVariants)
      .set({
        reserved: sql`${productVariants.reserved} + ${reservedDelta}`,
        version: sql`${productVariants.version} + 1`,
        updatedAt: sql`now()`,
      })
      .where(and(eq(productVariants.workspaceId, workspaceId), eq(productVariants.id, variantId)));
  }
  const [confirmed] = await tx
    .update(orders)
    .set({ status: 'confirmed', version: sql`${orders.version} + 1`, updatedAt: sql`now()` })
    .where(
      and(eq(orders.workspaceId, workspaceId), eq(orders.id, order.id), eq(orders.status, 'new'))
    )
    .returning();
  if (!confirmed) {
    throw new Error('order_state_changed');
  }
  return toConfirmResult(confirmed, items, request, canReadInbox, false);
}

/**
 * Confirms a new order and reserves its stock in one transaction. The order is found only inside the
 * validated workspace (a missing or other-workspace id is the same not-found). Before any order is read
 * the acting member is re-checked and share-locked (active member, active workspace, stored role grants
 * the permission); then the order row is locked, then the product rows (shared) and the variant rows in id order, and each variant is checked
 * against the combined quantity of its lines before anything is written. Each line gets one reserve movement. Confirming an
 * already confirmed order replays it without a second reservation; any other state is refused.
 */
export async function confirmOrder(
  db: Database,
  request: ConfirmOrderRequest
): Promise<ConfirmOrderResult> {
  if (!request.permissions.includes(ORDER_CONFIRM_PERMISSION)) {
    throw new OrderRequestError('forbidden');
  }
  return db.transaction((tx) => confirmInTransaction(tx, request));
}
