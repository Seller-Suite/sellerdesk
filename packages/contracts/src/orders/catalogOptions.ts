import { z } from 'zod';

import { BASIS_POINTS_MAX } from './constants';
import { basisPointsSchema, minorUnitsSchema } from './money';

export const CATALOG_OPTION_NAME_MAX = 80;
export const CATALOG_OPTION_VALUE_MAX = 100;
export const CATALOG_OPTIONS_PER_VARIANT_MAX = 8;

/** Stable identity for a merchant-entered option name or value, independent of casing and extra spaces. */
export function normalizeCatalogOption(text: string): string {
  return text.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

/** Reject control characters and bound both the entered text and the normalized workspace key. */
function optionText(maxLength: number) {
  return z
    .string()
    .trim()
    .min(1)
    .max(maxLength)
    .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u)
    .refine((text) => {
      const normalized = normalizeCatalogOption(text);
      return normalized.length > 0 && normalized.length <= maxLength;
    }, 'Option must have a non-empty normalized name within the length limit.');
}

export const catalogOptionInputSchema = z.strictObject({
  name: optionText(CATALOG_OPTION_NAME_MAX),
  value: optionText(CATALOG_OPTION_VALUE_MAX),
});

export const catalogOptionSelectionSchema = z.strictObject({
  nameId: z.uuid(),
  valueId: z.uuid(),
  name: optionText(CATALOG_OPTION_NAME_MAX),
  value: optionText(CATALOG_OPTION_VALUE_MAX),
});

export const catalogOptionNamePageSchema = z.strictObject({
  items: z
    .array(z.strictObject({ id: z.uuid(), name: optionText(CATALOG_OPTION_NAME_MAX) }))
    .max(100),
  cursor: z.uuid().nullable(),
});

export const catalogOptionValuePageSchema = z.strictObject({
  items: z
    .array(z.strictObject({ id: z.uuid(), value: optionText(CATALOG_OPTION_VALUE_MAX) }))
    .max(100),
  cursor: z.uuid().nullable(),
});

export const catalogDiscountSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('flat'), amountMinor: minorUnitsSchema }),
  z.strictObject({ kind: z.literal('percent'), basisPoints: basisPointsSchema }),
]);
export type CatalogDiscount = z.infer<typeof catalogDiscountSchema>;
export type CatalogOptionInput = z.infer<typeof catalogOptionInputSchema>;
export type CatalogOptionSelection = z.infer<typeof catalogOptionSelectionSchema>;

/** Calculate a persisted effective unit price; percentage discount rounds half-up in whole minor units. */
export function calculateCatalogSalePrice(
  regularPriceMinor: number,
  discount?: CatalogDiscount
): number {
  const regular = minorUnitsSchema.parse(regularPriceMinor);
  if (discount === undefined) return regular;
  const validated = catalogDiscountSchema.parse(discount);
  const reduction =
    validated.kind === 'flat'
      ? validated.amountMinor
      : Math.floor((regular * validated.basisPoints + BASIS_POINTS_MAX / 2) / BASIS_POINTS_MAX);
  if (reduction > regular) {
    throw new RangeError('Discount cannot exceed the regular price.');
  }
  return regular - reduction;
}

export const catalogVariantDetailsSchema = z.strictObject({
  regularPriceMinor: minorUnitsSchema,
  discount: catalogDiscountSchema.nullable(),
  options: z.array(catalogOptionSelectionSchema).max(CATALOG_OPTIONS_PER_VARIANT_MAX),
});

export type CatalogVariantDetails = z.infer<typeof catalogVariantDetailsSchema>;
