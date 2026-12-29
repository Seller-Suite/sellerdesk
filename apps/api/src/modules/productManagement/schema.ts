import {
  basisPointsSchema,
  calculateCatalogSalePrice,
  CATALOG_OPTIONS_PER_VARIANT_MAX,
  catalogDiscountSchema,
  catalogOptionInputSchema,
  normalizeCatalogOption,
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

/** One variant as a seller edits it. Computed price, stock, status, currency and ids are server-owned. */
export const createVariantInputSchema = z
  .strictObject({
    label: singleLineText(ORDER_TEXT_MAX_LENGTH).optional(),
    sku: singleLineText(SKU_MAX_LENGTH).optional(),
    salePriceMinor: minorUnitsSchema.optional(),
    regularPriceMinor: minorUnitsSchema.optional(),
    discount: catalogDiscountSchema.optional(),
    options: z
      .array(catalogOptionInputSchema)
      .min(1)
      .max(CATALOG_OPTIONS_PER_VARIANT_MAX)
      .optional(),
    purchasePriceMinor: minorUnitsSchema.optional(),
    taxBasisPoints: basisPointsSchema.default(0),
  })
  .superRefine((variant, context) => {
    if ((variant.salePriceMinor === undefined) === (variant.regularPriceMinor === undefined)) {
      context.addIssue({
        code: 'custom',
        path: ['regularPriceMinor'],
        message: 'Supply exactly one regular price or legacy sale price.',
      });
    }
    if (variant.discount && variant.regularPriceMinor === undefined) {
      context.addIssue({
        code: 'custom',
        path: ['discount'],
        message: 'A discount requires a regular price.',
      });
    }
    if (variant.regularPriceMinor !== undefined) {
      try {
        calculateCatalogSalePrice(variant.regularPriceMinor, variant.discount);
      } catch {
        context.addIssue({
          code: 'custom',
          path: ['discount'],
          message: 'Discount cannot exceed the regular price.',
        });
      }
    }
    const seenNames = new Set<string>();
    for (const [index, option] of (variant.options ?? []).entries()) {
      const name = normalizeCatalogOption(option.name);
      if (seenNames.has(name)) {
        context.addIssue({
          code: 'custom',
          path: ['options', index, 'name'],
          message: 'A variant can have only one value for an option name.',
        });
      }
      seenNames.add(name);
    }
  });

export type CreateVariantInput = z.output<typeof createVariantInputSchema>;

/** Gives equivalent structured combinations stable ordering independent of entry order. */
export function sortedOptionInputs(variant: CreateVariantInput) {
  return [...(variant.options ?? [])].sort((a, b) => {
    const first = normalizeCatalogOption(a.name);
    const second = normalizeCatalogOption(b.name);
    return first < second ? -1 : first > second ? 1 : 0;
  });
}

/** A custom label may be supplied, otherwise a structured combination has an unambiguous display label. */
export function labelForVariant(variant: CreateVariantInput): string | undefined {
  if (variant.label !== undefined) return variant.label;
  if (!variant.options?.length) return undefined;
  return sortedOptionInputs(variant)
    .map((option) => option.name + ': ' + option.value)
    .join(' / ');
}

/** New-style prices use only the server-computed effective price; legacy prices already are effective. */
export function salePriceForVariant(variant: CreateVariantInput): number {
  if (variant.regularPriceMinor !== undefined) {
    return calculateCatalogSalePrice(variant.regularPriceMinor, variant.discount);
  }
  return minorUnitsSchema.parse(variant.salePriceMinor);
}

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
    if (!product.variants.length) return;
    const seenSkus = new Set<string>();
    const seenLabels = new Set<string>();
    const seenCombinations = new Set<string>();
    // A structured product has a common set of reusable option names for every variant.
    const structured = product.variants.some((variant) => variant.options !== undefined);
    const firstNames = JSON.stringify(
      sortedOptionInputs(product.variants[0]!).map((option) => normalizeCatalogOption(option.name))
    );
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
      if (structured) {
        const options = sortedOptionInputs(variant);
        const names = JSON.stringify(options.map((option) => normalizeCatalogOption(option.name)));
        if (!options.length || names !== firstNames) {
          context.addIssue({
            code: 'custom',
            path: ['variants', index, 'options'],
            message: 'Every structured variant needs the same option names.',
          });
        }
        const key = JSON.stringify(
          options.map((option) => [
            normalizeCatalogOption(option.name),
            normalizeCatalogOption(option.value),
          ])
        );
        if (seenCombinations.has(key)) {
          context.addIssue({
            code: 'custom',
            path: ['variants', index, 'options'],
            message: 'Each variant needs a distinct option combination.',
          });
        }
        seenCombinations.add(key);
      }
      const label = labelForVariant(variant);
      if (label !== undefined && label.length > ORDER_TEXT_MAX_LENGTH) {
        context.addIssue({
          code: 'custom',
          path: ['variants', index, 'label'],
          message: 'Use a shorter variant label.',
        });
      }
      if (product.variants.length < 2) {
        return;
      }
      if (label === undefined) {
        context.addIssue({
          code: 'custom',
          path: ['variants', index, 'label'],
          message: PRODUCT_MESSAGES.LABEL_REQUIRED,
        });
        return;
      }
      const labelKey = label.toLowerCase();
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
