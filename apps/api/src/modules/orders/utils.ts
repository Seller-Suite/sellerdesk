import { createHash } from 'node:crypto';

import {
  canonicalizeCreateOrderInput,
  isWorkspaceRole,
  MAX_MINOR_UNITS,
  OrderDomainError,
  roleHasPermission,
  toPublicOrder,
  WorkspaceStatus,
  type AddressSnapshot,
  type CreateManualOrderInput,
  type OrderRecord,
  type Permission,
  type PublicOrder,
  type StockLevel,
} from '@repo/contracts';
import {
  productVariants,
  products,
  workspaceMembers,
  workspaces,
  type orderItems,
  type orders,
} from '@repo/database';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';

import { ORDER_CURSOR_VERSION } from './constants';
import { OrderRequestError } from './errors';
import type { Tx } from './types';

const actorIdSchema = z.uuid();

/** The only cursor payload accepted: a version tag and a positive order sequence. */
const orderCursorSchema = z.strictObject({
  v: z.literal(ORDER_CURSOR_VERSION),
  s: z.int().min(1).max(MAX_MINOR_UNITS),
});

/** Lowercases every id so a UUID sent in another case is the same request. */
export function normalizeOrderInput(input: CreateManualOrderInput): CreateManualOrderInput {
  return {
    ...input,
    customerId: input.customerId.toLowerCase(),
    conversationId: input.conversationId?.toLowerCase(),
    lines: input.lines.map((line) => ({ ...line, variantId: line.variantId.toLowerCase() })),
  };
}

/** Hashes the canonical request together with the workspace and acting member, so only the same member can replay a key. */
export function hashOrderRequest(
  workspaceId: string,
  memberId: string,
  input: CreateManualOrderInput
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        workspaceId.toLowerCase(),
        memberId.toLowerCase(),
        canonicalizeCreateOrderInput(input),
      ])
    )
    .digest('hex');
}

/** Turns a pure order-domain failure into a field-level validation error. */
export function toValidationError(error: unknown, field: string): never {
  if (error instanceof OrderDomainError) {
    throw new OrderRequestError('validation_failed', { [field]: error.message });
  }
  throw error;
}

/** Rebuilds the stored shipping address, or null for a pickup or counter order, which keeps none. */
function toAddressSnapshot(order: typeof orders.$inferSelect): AddressSnapshot | null {
  if (
    order.shipRecipientName === null ||
    order.shipPhone === null ||
    order.shipLine1 === null ||
    order.shipCity === null ||
    order.shipState === null ||
    order.shipPostalCode === null ||
    order.shipCountry === null
  ) {
    return null;
  }
  return {
    recipientName: order.shipRecipientName,
    phone: order.shipPhone,
    line1: order.shipLine1,
    line2: order.shipLine2 ?? undefined,
    city: order.shipCity,
    state: order.shipState,
    postalCode: order.shipPostalCode,
    country: order.shipCountry,
  };
}

/** Builds the stored order record the public DTO is allowlisted from. */
export function toOrderRecord(
  order: typeof orders.$inferSelect,
  items: (typeof orderItems.$inferSelect)[]
): OrderRecord {
  if (!order.orderNumber) {
    throw new Error('order_number_missing');
  }
  return {
    id: order.id,
    version: order.version,
    orderNumber: order.orderNumber,
    customerId: order.customerId,
    conversationId: order.conversationId,
    currency: order.currency,
    status: order.status,
    paymentStatus: order.paymentStatus,
    fulfilmentStatus: order.fulfilmentStatus,
    returnStatus: order.returnStatus,
    fulfilmentMethod: order.fulfilmentMethod,
    items: items.map((item) => ({
      lineId: item.id,
      variantId: item.variantId,
      productName: item.productName,
      variantLabel: item.variantLabel,
      sku: item.sku,
      quantity: item.quantity,
      unitPriceMinor: item.unitPriceMinor,
      taxBasisPoints: item.taxBasisPoints,
      discountMinor: item.discountMinor,
      grossMinor: item.grossMinor,
      netMinor: item.netMinor,
      taxMinor: item.taxMinor,
      totalMinor: item.totalMinor,
      purchasePriceMinor: item.purchasePriceMinor,
    })),
    totals: {
      subtotalMinor: order.subtotalMinor,
      discountMinor: order.discountMinor,
      taxMinor: order.taxMinor,
      shippingMinor: order.shippingMinor,
      totalMinor: order.totalMinor,
    },
    shippingAddress: toAddressSnapshot(order),
    notes: order.notes,
    internalNote: order.internalNote,
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
    workspaceId: order.workspaceId,
    createdByMemberId: order.createdByMemberId,
    idempotencyKey: order.idempotencyKey,
    requestHash: order.requestHash,
  };
}

/** Builds the public order for a member, hiding the linked conversation unless both the stored role and the request's own claim allow reading the inbox. */
export function toMemberVisibleOrder(
  order: typeof orders.$inferSelect,
  items: (typeof orderItems.$inferSelect)[],
  permissions: readonly Permission[],
  canReadInbox: boolean
): PublicOrder {
  const publicOrder = toPublicOrder(toOrderRecord(order, items));
  return {
    ...publicOrder,
    conversationId:
      canReadInbox && permissions.includes('inbox.read') ? publicOrder.conversationId : null,
  };
}

/** Encodes the last order sequence of a page as an opaque base64url token. */
export function encodeOrderCursor(orderSequence: number): string {
  return Buffer.from(JSON.stringify({ v: ORDER_CURSOR_VERSION, s: orderSequence })).toString(
    'base64url'
  );
}

/** Decodes a page token back to its order sequence; anything not produced by `encodeOrderCursor` gives null. */
export function decodeOrderCursor(token: string): number | null {
  try {
    const bytes = Buffer.from(token, 'base64url');
    if (bytes.toString('base64url') !== token) {
      return null;
    }
    const parsed = orderCursorSchema.safeParse(JSON.parse(bytes.toString('utf8')));
    return parsed.success ? parsed.data.s : null;
  } catch {
    return null;
  }
}

/** The locked stock levels of the requested variants, plus the ones archived (or whose product is archived) at lock time. */
export type LockedVariants = {
  levels: Map<string, StockLevel>;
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
export async function lockVariantLevels(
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

/**
 * Confirms, inside the open transaction and before any order is read, that the acting member is still an
 * active member of this active workspace and that their stored role grants the permission. The workspace
 * row is share-locked first and the member row second (the one lock order every actor check uses), both until
 * the transaction ends, so a deletion, removal, demotion or reassignment completed first is seen and one
 * started later waits for this write. When the request carries the session's `userId`, the member row must
 * belong to exactly that account, so a membership reassigned to someone else after sign-in is refused.
 * Returns whether the stored role may read the inbox, which the request's own claim can only narrow.
 */
export async function authorizeOrderActor(
  tx: Tx,
  actor: { workspaceId: string; memberId: string; userId?: string },
  permission: Permission
): Promise<boolean> {
  const { workspaceId, memberId, userId } = actor;
  if (
    !actorIdSchema.safeParse(workspaceId).success ||
    !actorIdSchema.safeParse(memberId).success ||
    (userId !== undefined && !actorIdSchema.safeParse(userId).success)
  ) {
    throw new OrderRequestError('forbidden');
  }
  const [workspace] = await tx
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(and(eq(workspaces.id, workspaceId), eq(workspaces.status, WorkspaceStatus.ACTIVE)))
    .for('share');
  if (!workspace) {
    throw new OrderRequestError('forbidden');
  }
  const [member] = await tx
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspaceId),
        eq(workspaceMembers.id, memberId),
        userId === undefined ? undefined : eq(workspaceMembers.userId, userId),
        isNull(workspaceMembers.removedAt)
      )
    )
    .for('share');
  if (!member || !isWorkspaceRole(member.role) || !roleHasPermission(member.role, permission)) {
    throw new OrderRequestError('forbidden');
  }
  return roleHasPermission(member.role, 'inbox.read');
}
