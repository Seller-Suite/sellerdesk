import { z } from 'zod';
import { COUNTRY_CODE_PATTERN } from '../workspaceDetails';
import {
  ADDRESS_NAME_MAX_LENGTH,
  ADDRESS_PART_MAX_LENGTH,
  ADDRESS_REQUIRED_FULFILMENT_METHODS,
  DEFAULT_FULFILMENT_METHOD,
  FULFILMENT_ADDRESS_MESSAGES,
  FULFILMENT_METHODS,
  INDIA_PIN_CODE_PATTERN,
  MAX_MINOR_UNITS,
  ORDER_FULFILMENT_STATUSES,
  ORDER_LINES_MAX,
  ORDER_NOTES_MAX_LENGTH,
  ORDER_PAYMENT_STATUSES,
  ORDER_RETURN_STATUSES,
  ORDER_STATUSES,
  ORDER_TEXT_MAX_LENGTH,
  PHONE_E164_PATTERN,
  POSTAL_CODE_MAX_LENGTH,
} from './constants';
import {
  basisPointsSchema,
  minorUnitsSchema,
  orderCurrencySchema,
  orderQuantitySchema,
} from './money';
import { stableStringify } from './utils';

/** A trimmed, non-empty string capped at the given length. */
const trimmedText = (maxLength: number) => z.string().trim().min(1).max(maxLength);

/** The shipping address as typed for one order; a snapshot, never a live link to the customer. */
export const addressSnapshotSchema = z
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
    {
      message: 'Indian addresses need a six-digit PIN code.',
      path: ['postalCode'],
    }
  );

export type AddressSnapshot = z.infer<typeof addressSnapshotSchema>;

export const fulfilmentMethodSchema = z.enum(FULFILMENT_METHODS);

export type FulfilmentMethod = z.infer<typeof fulfilmentMethodSchema>;

/** True when the method delivers goods to the customer and so needs a shipping address. */
export function fulfilmentMethodNeedsAddress(method: FulfilmentMethod): boolean {
  return (ADDRESS_REQUIRED_FULFILMENT_METHODS as readonly FulfilmentMethod[]).includes(method);
}

/** The method a create request means: an omitted one is courier, so requests made before methods existed keep working. */
export function resolveFulfilmentMethod(input: {
  fulfilmentMethod?: FulfilmentMethod | undefined;
}): FulfilmentMethod {
  return input.fulfilmentMethod ?? DEFAULT_FULFILMENT_METHOD;
}

/**
 * One requested line. Names, SKU, catalog price and tax rate are read from the catalog by the
 * server and snapshotted; a client-sent tax rate, total or cost is rejected.
 */
export const createOrderLineInputSchema = z.strictObject({
  variantId: z.uuid(),
  quantity: orderQuantitySchema,
  unitPriceMinor: minorUnitsSchema.optional(),
  discountMinor: minorUnitsSchema.default(0),
});

/**
 * A manual order from Orders, Customer details or a chat. The workspace comes from the path and
 * the session, never from this body, and the currency is the workspace's (an optional value must
 * match it, see `resolveOrderCurrency`); totals, numbers and every status are server-owned.
 * `fulfilmentMethod` defaults to courier when omitted. Courier and local delivery need a shipping
 * address; pickup and counter orders must not carry one.
 */
export const createManualOrderInputSchema = z
  .strictObject({
    customerId: z.uuid(),
    conversationId: z.uuid().optional(),
    currency: orderCurrencySchema.optional(),
    lines: z.array(createOrderLineInputSchema).min(1).max(ORDER_LINES_MAX),
    shippingMinor: minorUnitsSchema.default(0),
    fulfilmentMethod: fulfilmentMethodSchema.optional(),
    shippingAddress: addressSnapshotSchema.optional(),
    notes: z.string().trim().max(ORDER_NOTES_MAX_LENGTH).optional(),
  })
  .superRefine((order, context) => {
    const needsAddress = fulfilmentMethodNeedsAddress(resolveFulfilmentMethod(order));
    if (needsAddress && !order.shippingAddress) {
      context.addIssue({
        code: 'custom',
        path: ['shippingAddress'],
        message: FULFILMENT_ADDRESS_MESSAGES.ADDRESS_REQUIRED,
      });
    }
    if (!needsAddress && order.shippingAddress) {
      context.addIssue({
        code: 'custom',
        path: ['shippingAddress'],
        message: FULFILMENT_ADDRESS_MESSAGES.ADDRESS_NOT_ALLOWED,
      });
    }
  });

export type CreateManualOrderInput = z.infer<typeof createManualOrderInputSchema>;

/** Server snapshot of one line. Catalog edits never rewrite it. */
export const orderItemSnapshotSchema = z.strictObject({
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

export const orderTotalsSchema = z.strictObject({
  subtotalMinor: minorUnitsSchema,
  discountMinor: minorUnitsSchema,
  taxMinor: minorUnitsSchema,
  shippingMinor: minorUnitsSchema,
  totalMinor: minorUnitsSchema,
});

/** What the seller-facing API may return for an order: no tenant, actor, idempotency or cost fields. */
export const publicOrderItemSchema = orderItemSnapshotSchema;

export const publicOrderSchema = z.strictObject({
  id: z.uuid(),
  /** Bumped on every change of the order's own state; a state-reversing step sends the version it was shown. */
  version: z.int().min(1).max(MAX_MINOR_UNITS),
  orderNumber: trimmedText(ORDER_TEXT_MAX_LENGTH),
  customerId: z.uuid(),
  conversationId: z.uuid().nullable(),
  currency: orderCurrencySchema,
  status: z.enum(ORDER_STATUSES),
  paymentStatus: z.enum(ORDER_PAYMENT_STATUSES),
  fulfilmentStatus: z.enum(ORDER_FULFILMENT_STATUSES),
  returnStatus: z.enum(ORDER_RETURN_STATUSES),
  fulfilmentMethod: fulfilmentMethodSchema,
  items: z.array(publicOrderItemSchema),
  totals: orderTotalsSchema,
  /** Null for pickup and counter orders, which have no delivery address. */
  shippingAddress: addressSnapshotSchema.nullable(),
  notes: z.string().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export type PublicOrder = z.infer<typeof publicOrderSchema>;

/** The body of a state-reversing step (pack, unpack): the order version the caller last saw, so a delayed retry cannot undo a later action. */
export const orderVersionPreconditionSchema = z.strictObject({
  expectedVersion: z.int().min(1).max(MAX_MINOR_UNITS),
});

export type OrderVersionPrecondition = z.infer<typeof orderVersionPreconditionSchema>;

/** The body of an inspected return restock: the order lines whose returned goods passed inspection and how many units go back on the shelf. Each line may appear once. */
export const restockReturnInputSchema = z.strictObject({
  lines: z
    .array(z.strictObject({ orderItemId: z.uuid(), quantity: orderQuantitySchema }))
    .min(1)
    .max(ORDER_LINES_MAX)
    .refine(
      (lines) => new Set(lines.map((line) => line.orderItemId.toLowerCase())).size === lines.length,
      'Each order line may appear only once.'
    ),
});

export type RestockReturnInput = z.infer<typeof restockReturnInputSchema>;

/** The stored order, including tenant, actor, idempotency and cost fields that never leave the server. */
export const orderRecordSchema = publicOrderSchema.extend({
  workspaceId: z.uuid(),
  createdByMemberId: z.uuid(),
  idempotencyKey: z.string(),
  requestHash: z.string(),
  internalNote: z.string().nullable(),
  items: z.array(
    orderItemSnapshotSchema.extend({
      purchasePriceMinor: minorUnitsSchema.nullable(),
    })
  ),
});

export type OrderRecord = z.infer<typeof orderRecordSchema>;

/** Builds the response from an explicit allowlist, so a new internal column cannot leak by default. */
export function toPublicOrder(record: OrderRecord): PublicOrder {
  return publicOrderSchema.parse({
    id: record.id,
    version: record.version,
    orderNumber: record.orderNumber,
    customerId: record.customerId,
    conversationId: record.conversationId,
    currency: record.currency,
    status: record.status,
    paymentStatus: record.paymentStatus,
    fulfilmentStatus: record.fulfilmentStatus,
    returnStatus: record.returnStatus,
    fulfilmentMethod: record.fulfilmentMethod,
    items: record.items.map((item) => ({
      lineId: item.lineId,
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
    })),
    totals: record.totals,
    shippingAddress: record.shippingAddress,
    notes: record.notes,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  });
}

/**
 * Deterministic form of a create request, parsed first so defaults count; the API hashes it to detect a reused key.
 * A courier method, explicit or omitted, is left out so the form of a request made before methods existed does not change
 * and its key still replays.
 */
export function canonicalizeCreateOrderInput(input: unknown): string {
  const { fulfilmentMethod, ...rest } = createManualOrderInputSchema.parse(input);
  const isDefaultMethod =
    resolveFulfilmentMethod({ fulfilmentMethod }) === DEFAULT_FULFILMENT_METHOD;
  return stableStringify(isDefaultMethod ? rest : { ...rest, fulfilmentMethod });
}
