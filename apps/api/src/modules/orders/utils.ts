import { createHash } from 'node:crypto';

import {
  canonicalizeCreateOrderInput,
  MAX_MINOR_UNITS,
  OrderDomainError,
  type CreateManualOrderInput,
  type OrderRecord,
} from '@repo/contracts';
import type { orderItems, orders } from '@repo/database';
import { z } from 'zod';

import { ORDER_CURSOR_VERSION } from './constants';
import { OrderRequestError } from './errors';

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
    orderNumber: order.orderNumber,
    customerId: order.customerId,
    conversationId: order.conversationId,
    currency: order.currency,
    status: order.status,
    paymentStatus: order.paymentStatus,
    fulfilmentStatus: order.fulfilmentStatus,
    returnStatus: order.returnStatus,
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
    shippingAddress: {
      recipientName: order.shipRecipientName,
      phone: order.shipPhone,
      line1: order.shipLine1,
      line2: order.shipLine2 ?? undefined,
      city: order.shipCity,
      state: order.shipState,
      postalCode: order.shipPostalCode,
      country: order.shipCountry,
    },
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
