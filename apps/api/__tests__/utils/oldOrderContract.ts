/**
 * Frozen response contract from 714e259, as installed clients understood it before fulfilment methods.
 * The constants and nested schemas intentionally duplicate historical values rather than import live
 * contracts. Never update this fixture to match a newer server schema.
 */
import { z } from 'zod';

const MAX_MINOR_UNITS = 2_147_483_647;
const ORDER_TEXT_MAX_LENGTH = 200;
const ADDRESS_NAME_MAX_LENGTH = 120;
const ADDRESS_PART_MAX_LENGTH = 100;
const POSTAL_CODE_MAX_LENGTH = 12;
const ORDER_LINE_QUANTITY_MAX = 10_000;
const BASIS_POINTS_MAX = 10_000;
const PHONE_E164_PATTERN = /^\+[1-9]\d{6,14}$/;
const INDIA_PIN_CODE_PATTERN = /^[1-9]\d{5}$/;
const COUNTRY_CODE_PATTERN = /^[A-Z]{2}$/;
const ORDER_STATUSES = [
  'new',
  'confirmed',
  'processing',
  'shipped',
  'delivered',
  'cancelled',
  'returned',
] as const;
const ORDER_PAYMENT_STATUSES = ['unpaid', 'partially_paid', 'paid', 'refunded'] as const;
const ORDER_FULFILMENT_STATUSES = ['unfulfilled', 'packed', 'shipped', 'delivered', 'rto'] as const;
const ORDER_RETURN_STATUSES = [
  'none',
  'requested',
  'approved',
  'rejected',
  'received',
  'closed',
] as const;

/** A trimmed, non-empty string capped at the historical length. */
const trimmedText = (maxLength: number) => z.string().trim().min(1).max(maxLength);

const minorUnitsSchema = z.int().min(0).max(MAX_MINOR_UNITS);
const basisPointsSchema = z.int().min(0).max(BASIS_POINTS_MAX);
const orderQuantitySchema = z.int().min(1).max(ORDER_LINE_QUANTITY_MAX);
const orderCurrencySchema = z.enum(['INR']);

const addressSnapshotSchema = z
  .strictObject({
    recipientName: trimmedText(ADDRESS_NAME_MAX_LENGTH),
    phone: z.string().regex(PHONE_E164_PATTERN),
    line1: trimmedText(ORDER_TEXT_MAX_LENGTH),
    line2: trimmedText(ORDER_TEXT_MAX_LENGTH).optional(),
    city: trimmedText(ADDRESS_PART_MAX_LENGTH),
    state: trimmedText(ADDRESS_PART_MAX_LENGTH),
    postalCode: trimmedText(POSTAL_CODE_MAX_LENGTH),
    country: z.string().regex(COUNTRY_CODE_PATTERN),
  })
  .refine(
    (address) => address.country !== 'IN' || INDIA_PIN_CODE_PATTERN.test(address.postalCode),
    { message: 'Indian addresses need a six-digit PIN code.', path: ['postalCode'] }
  );

const publicOrderItemSchema = z.strictObject({
  lineId: z.uuid(),
  variantId: z.uuid(),
  productName: trimmedText(ORDER_TEXT_MAX_LENGTH),
  variantLabel: trimmedText(ORDER_TEXT_MAX_LENGTH).nullable(),
  sku: trimmedText(ORDER_TEXT_MAX_LENGTH).nullable(),
  quantity: orderQuantitySchema,
  unitPriceMinor: minorUnitsSchema,
  taxBasisPoints: basisPointsSchema,
  discountMinor: minorUnitsSchema,
  grossMinor: minorUnitsSchema,
  netMinor: minorUnitsSchema,
  taxMinor: minorUnitsSchema,
  totalMinor: minorUnitsSchema,
});

const orderTotalsSchema = z.strictObject({
  subtotalMinor: minorUnitsSchema,
  discountMinor: minorUnitsSchema,
  taxMinor: minorUnitsSchema,
  shippingMinor: minorUnitsSchema,
  totalMinor: minorUnitsSchema,
});

const orderPaymentSummarySchema = z.strictObject({
  paidMinor: z.int().min(0),
  refundedMinor: z.int().min(0),
  netPaidMinor: minorUnitsSchema,
  remainingMinor: minorUnitsSchema,
});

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
