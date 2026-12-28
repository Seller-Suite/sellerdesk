import {
  basisPointsSchema,
  MAX_MINOR_UNITS,
  minorUnitsSchema,
  ORDER_TEXT_MAX_LENGTH,
  PRODUCT_CATEGORY_MAX_LENGTH,
  PRODUCT_DESCRIPTION_MAX_LENGTH,
  PRODUCT_NAME_MAX_LENGTH,
  SKU_MAX_LENGTH,
  STOCK_REASON_MAX_LENGTH,
} from '@repo/contracts';
import { z } from 'zod';

import { CONTACT_DETAIL_PATTERN, PRODUCT_MESSAGES, PRODUCT_VARIANTS_MAX } from './constants';

/** Single-line text has no control characters; a description may also keep tabs and line breaks. */
const SINGLE_LINE_PATTERN = /^[^\p{Cc}]*$/u;
const MULTI_LINE_PATTERN = /^[^\p{Cc}]*(?:[\t\n\r][^\p{Cc}]*)*$/u;

/** A trimmed, non-empty, single-line string no longer than the schema column allows. */
function singleLineText(maxLength: number) {
  return z
    .string()
    .trim()
    .min(1)
    .max(maxLength)
    .regex(SINGLE_LINE_PATTERN, PRODUCT_MESSAGES.NO_CONTROL_CHARACTERS);
}

/** One variant as a seller edits it. Stock, status, currency and ids are server-owned and rejected. */
export const createVariantInputSchema = z.strictObject({
  label: singleLineText(ORDER_TEXT_MAX_LENGTH).optional(),
  sku: singleLineText(SKU_MAX_LENGTH).optional(),
  salePriceMinor: minorUnitsSchema,
  purchasePriceMinor: minorUnitsSchema.optional(),
  taxBasisPoints: basisPointsSchema.default(0),
});

/** The product a seller creates, with its variants, as one strict request body. */
export const createProductInputSchema = z
  .strictObject({
    name: singleLineText(PRODUCT_NAME_MAX_LENGTH),
    description: z
      .string()
      .trim()
      .min(1)
      .max(PRODUCT_DESCRIPTION_MAX_LENGTH)
      .regex(MULTI_LINE_PATTERN, PRODUCT_MESSAGES.NO_CONTROL_CHARACTERS)
      .optional(),
    category: singleLineText(PRODUCT_CATEGORY_MAX_LENGTH).optional(),
    variants: z.array(createVariantInputSchema).min(1).max(PRODUCT_VARIANTS_MAX),
  })
  .superRefine((product, context) => {
    const seenSkus = new Set<string>();
    const seenLabels = new Set<string>();
    product.variants.forEach((variant, index) => {
      if (variant.sku !== undefined) {
        if (seenSkus.has(variant.sku)) {
          context.addIssue({
            code: 'custom',
            path: ['variants', index, 'sku'],
            message: PRODUCT_MESSAGES.SKU_DUPLICATE_IN_REQUEST,
          });
        }
        seenSkus.add(variant.sku);
      }
      if (product.variants.length < 2) {
        return;
      }
      if (variant.label === undefined) {
        context.addIssue({
          code: 'custom',
          path: ['variants', index, 'label'],
          message: PRODUCT_MESSAGES.LABEL_REQUIRED,
        });
        return;
      }
      const labelKey = variant.label.toLowerCase();
      if (seenLabels.has(labelKey)) {
        context.addIssue({
          code: 'custom',
          path: ['variants', index, 'label'],
          message: PRODUCT_MESSAGES.LABEL_DUPLICATE_IN_REQUEST,
        });
      }
      seenLabels.add(labelKey);
    });
  });

export type CreateProductInput = z.output<typeof createProductInputSchema>;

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
