import { z } from 'zod';

import {
  CATALOG_STATUSES,
  ORDER_TEXT_MAX_LENGTH,
  PRODUCT_CATEGORY_MAX_LENGTH,
  PRODUCT_DESCRIPTION_MAX_LENGTH,
  PRODUCT_NAME_MAX_LENGTH,
  SKU_MAX_LENGTH,
} from './constants';
import {
  calculateCatalogSalePrice,
  CATALOG_OPTIONS_PER_VARIANT_MAX,
  catalogDiscountSchema,
  catalogOptionInputSchema,
  catalogVariantDetailsSchema,
  normalizeCatalogOption,
} from './catalogOptions';
import { basisPointsSchema, minorUnitsSchema } from './money';

/** The most variants one product may be created with, so a request stays bounded. */
export const PRODUCT_VARIANTS_MAX = 100;

export const PRODUCT_INPUT_MESSAGES = {
  SKU_DUPLICATE_IN_REQUEST: 'Each variant needs its own SKU.',
  LABEL_REQUIRED: 'Name each variant when a product has more than one.',
  LABEL_DUPLICATE_IN_REQUEST: 'Each variant needs its own label.',
  NO_CONTROL_CHARACTERS: 'Remove control characters.',
} as const;

/** Single-line text has no control characters; a description may also keep tabs and line breaks. */
const SINGLE_LINE_PATTERN = /^[^\p{Cc}]*$/u;
const MULTI_LINE_PATTERN = /^[^\p{Cc}]*(?:[\t\n\r][^\p{Cc}]*)*$/u;

/** A trimmed, non-empty, single-line string no longer than the schema column allows. */
export function singleLineText(maxLength: number) {
  return z
    .string()
    .trim()
    .min(1)
    .max(maxLength)
    .regex(SINGLE_LINE_PATTERN, PRODUCT_INPUT_MESSAGES.NO_CONTROL_CHARACTERS);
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
export function sortedOptionInputs(variant: Pick<CreateVariantInput, 'options'>) {
  return [...(variant.options ?? [])].sort((a, b) => {
    const first = normalizeCatalogOption(a.name);
    const second = normalizeCatalogOption(b.name);
    return first < second ? -1 : first > second ? 1 : 0;
  });
}

/** A custom label may be supplied, otherwise a structured combination has an unambiguous display label. */
export function labelForVariant(
  variant: Pick<CreateVariantInput, 'label' | 'options'>
): string | undefined {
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
      .regex(MULTI_LINE_PATTERN, PRODUCT_INPUT_MESSAGES.NO_CONTROL_CHARACTERS)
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
            message: PRODUCT_INPUT_MESSAGES.SKU_DUPLICATE_IN_REQUEST,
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
          message: PRODUCT_INPUT_MESSAGES.LABEL_REQUIRED,
        });
        return;
      }
      const labelKey = label.toLowerCase();
      if (seenLabels.has(labelKey)) {
        context.addIssue({
          code: 'custom',
          path: ['variants', index, 'label'],
          message: PRODUCT_INPUT_MESSAGES.LABEL_DUPLICATE_IN_REQUEST,
        });
      }
      seenLabels.add(labelKey);
    });
  });

export type CreateProductInput = z.output<typeof createProductInputSchema>;

/** Non-empty bounded public text, with no normalization of the server's response. */
function publicText(maxLength: number) {
  return z
    .string()
    .min(1)
    .max(maxLength)
    .refine((text) => text.trim().length > 0);
}

/** Public stock, never a client-provided count. */
const publicProductStockSchema = z
  .strictObject({
    onHand: minorUnitsSchema,
    reserved: minorUnitsSchema,
    available: minorUnitsSchema,
  })
  .refine(
    (stock) => stock.reserved <= stock.onHand && stock.available === stock.onHand - stock.reserved
  );

/** Exact public projection of a newly created or replayed variant, excluding cost and tenant internals. */
export const createdProductVariantSchema = z
  .strictObject({
    id: z.uuid(),
    productId: z.uuid(),
    sku: publicText(SKU_MAX_LENGTH).nullable(),
    label: publicText(ORDER_TEXT_MAX_LENGTH).nullable(),
    salePriceMinor: minorUnitsSchema,
    details: catalogVariantDetailsSchema.optional(),
    taxBasisPoints: basisPointsSchema,
    status: z.enum(CATALOG_STATUSES),
    stock: publicProductStockSchema,
    version: z.int().min(1),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .refine((variant) => {
    if (!variant.details) return true;
    try {
      return (
        calculateCatalogSalePrice(
          variant.details.regularPriceMinor,
          variant.details.discount ?? undefined
        ) === variant.salePriceMinor
      );
    } catch {
      return false;
    }
  });

/** Existing products may have evolved since creation; do not assume zero stock or initial status on replay. */
export const createdProductSchema = z
  .strictObject({
    id: z.uuid(),
    name: publicText(PRODUCT_NAME_MAX_LENGTH),
    description: publicText(PRODUCT_DESCRIPTION_MAX_LENGTH).nullable(),
    category: publicText(PRODUCT_CATEGORY_MAX_LENGTH).nullable(),
    status: z.enum(CATALOG_STATUSES),
    currency: z.string().regex(/^[A-Z]{3}$/),
    version: z.int().min(1),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    variants: z.array(createdProductVariantSchema).min(1),
  })
  .refine((product) => product.variants.every((variant) => variant.productId === product.id))
  .refine(
    (product) =>
      new Set(product.variants.map((variant) => variant.id)).size === product.variants.length
  );

export const createProductResponseSchema = z.strictObject({ product: createdProductSchema });
export type CreatedProduct = z.infer<typeof createdProductSchema>;
export type CreatedProductVariant = z.infer<typeof createdProductVariantSchema>;
