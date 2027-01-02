import { z } from 'zod';

import {
  MAX_MINOR_UNITS,
  ORDER_TEXT_MAX_LENGTH,
  SKU_MAX_LENGTH,
  STOCK_REASON_MAX_LENGTH,
} from './constants';

/** The established server validator: positive adds stock, negative removes it, zero is not an adjustment. */
const adjustmentQuantitySchema = z
  .int()
  .min(-MAX_MINOR_UNITS)
  .max(MAX_MINOR_UNITS)
  .refine((quantity) => quantity !== 0, 'Enter a whole number other than zero.');

/** Matches an email address or a run of ten or more digits (phone-like, with common separators). */
const CONTACT_DETAIL_PATTERN = /\S+@\S+|(?:\d[\s().-]*){10,}/;

/** Exactly the existing server rule: trim the reason, require it and leave control/contact details out. */
const adjustmentReasonSchema = z
  .string()
  .trim()
  .min(1)
  .max(STOCK_REASON_MAX_LENGTH, { abort: true })
  .regex(/^[^\p{Cc}]*$/u, 'Remove control characters.')
  .refine(
    (reason) => !CONTACT_DETAIL_PATTERN.test(reason),
    'Leave contact details out of the reason.'
  );

/** Only these two seller-editable values are accepted; actor, variant, stock and kind are server-owned. */
export const adjustStockInputSchema = z.strictObject({
  quantity: adjustmentQuantitySchema,
  reason: adjustmentReasonSchema,
});

export type AdjustStockInput = z.output<typeof adjustStockInputSchema>;

/** The caller addresses exactly one workspace and variant; the server validates membership independently. */
export const adjustStockScopeSchema = z.strictObject({
  workspaceId: z.uuid(),
  variantId: z.uuid(),
});

export type AdjustStockScope = z.input<typeof adjustStockScopeSchema>;

const stockCount = z.int().min(0).max(MAX_MINOR_UNITS);

const adjustedStockSchema = z
  .strictObject({
    onHand: stockCount,
    reserved: stockCount,
    available: stockCount,
  })
  .refine(
    (stock) => stock.reserved <= stock.onHand && stock.available === stock.onHand - stock.reserved
  );

/** The append-only adjustment returned by the server, with no member/workspace/customer details. */
export const publicStockAdjustmentSchema = z.strictObject({
  id: z.uuid(),
  variantId: z.uuid(),
  quantity: adjustmentQuantitySchema,
  reason: z.string().refine((reason) => {
    const normalized = adjustmentReasonSchema.safeParse(reason);
    return normalized.success && normalized.data === reason;
  }),
  createdAt: z.iso.datetime(),
});

/** Current authoritative variant snapshot; a replay may see stock after a later movement. */
export const publicAdjustedVariantSchema = z.strictObject({
  id: z.uuid(),
  productId: z.uuid(),
  sku: z.string().max(SKU_MAX_LENGTH).nullable(),
  label: z.string().max(ORDER_TEXT_MAX_LENGTH).nullable(),
  status: z.enum(['active', 'archived']),
  stock: adjustedStockSchema,
  version: z.int().min(1),
  updatedAt: z.iso.datetime(),
});

/** A successful response contains only the movement and its corresponding variant. */
export const adjustStockResponseSchema = z
  .strictObject({
    adjustment: publicStockAdjustmentSchema,
    variant: publicAdjustedVariantSchema,
  })
  .refine(
    ({ adjustment, variant }) => adjustment.variantId.toLowerCase() === variant.id.toLowerCase(),
    {
      message: 'The adjustment must belong to the returned variant.',
    }
  );

export type PublicStockAdjustment = z.output<typeof publicStockAdjustmentSchema>;
export type PublicAdjustedVariant = z.output<typeof publicAdjustedVariantSchema>;
export type AdjustStockResponse = z.output<typeof adjustStockResponseSchema>;
