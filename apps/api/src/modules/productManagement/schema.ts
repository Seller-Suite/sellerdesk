import { MAX_MINOR_UNITS, singleLineText, STOCK_REASON_MAX_LENGTH } from '@repo/contracts';
import { z } from 'zod';

import { CONTACT_DETAIL_PATTERN, PRODUCT_MESSAGES } from './constants';

export {
  createProductInputSchema,
  createVariantInputSchema,
  labelForVariant,
  salePriceForVariant,
  sortedOptionInputs,
  type CreateProductInput,
  type CreateVariantInput,
} from '@repo/contracts';

/**
 * A manual stock adjustment: a signed whole quantity (not zero, within the stored movement bounds) and a
 * trimmed, single-line reason. Variant, workspace, member and kind are server-owned and rejected.
 */
export const adjustStockInputSchema = z.strictObject({
  quantity: z
    .int()
    .min(-MAX_MINOR_UNITS)
    .max(MAX_MINOR_UNITS)
    .refine((quantity) => quantity !== 0, PRODUCT_MESSAGES.QUANTITY_NONZERO),
  reason: singleLineText(STOCK_REASON_MAX_LENGTH).refine(
    (reason) => !CONTACT_DETAIL_PATTERN.test(reason),
    PRODUCT_MESSAGES.NO_CONTACT_DETAILS
  ),
});

export type AdjustStockInput = z.output<typeof adjustStockInputSchema>;
