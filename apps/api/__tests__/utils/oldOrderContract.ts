import {
  MAX_MINOR_UNITS,
  ORDER_FULFILMENT_STATUSES,
  ORDER_PAYMENT_STATUSES,
  ORDER_RETURN_STATUSES,
  ORDER_STATUSES,
  ORDER_TEXT_MAX_LENGTH,
  addressSnapshotSchema,
  orderCurrencySchema,
  orderPaymentSummarySchema,
  orderQuantitySchema,
  orderTotalsSchema,
  publicOrderItemSchema,
} from '@repo/contracts';
/**
 * The order response contract exactly as installed clients had it at base 714e259, before fulfilment methods.
 * Copied verbatim and never updated: it stands in for an old client, so a change to the current contract that
 * old clients would reject fails against it. Do not "fix" it to match new code.
 */
import { z } from 'zod';

/** A trimmed, non-empty string capped at the given length. */
const trimmedText = (maxLength: number) => z.string().trim().min(1).max(maxLength);

export const oldPublicOrderSchema = z.strictObject({
  id: z.uuid(),
  version: z.int().min(1).max(MAX_MINOR_UNITS),
  orderNumber: trimmedText(ORDER_TEXT_MAX_LENGTH),
  customerId: z.uuid(),
  conversationId: z.uuid().nullable(),
  currency: orderCurrencySchema,
  status: z.enum(ORDER_STATUSES),
  paymentStatus: z.enum(ORDER_PAYMENT_STATUSES),
  fulfilmentStatus: z.enum(ORDER_FULFILMENT_STATUSES),
  returnStatus: z.enum(ORDER_RETURN_STATUSES),
  items: z.array(publicOrderItemSchema),
  totals: orderTotalsSchema,
  shippingAddress: addressSnapshotSchema,
  notes: z.string().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export const oldOrderDetailSchema = oldPublicOrderSchema.extend({
  payment: orderPaymentSummarySchema,
});

export const oldOrderDetailResponseSchema = z.strictObject({ order: oldOrderDetailSchema });

export const oldOrderStepResponseSchema = z.strictObject({ order: oldPublicOrderSchema });

export const oldRestockReturnResponseSchema = z.strictObject({
  order: oldPublicOrderSchema,
  restocked: z.array(z.strictObject({ orderItemId: z.uuid(), quantity: orderQuantitySchema })),
});
