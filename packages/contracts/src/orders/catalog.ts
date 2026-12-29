import { z } from 'zod';

import {
  BASIS_POINTS_MAX,
  MAX_MINOR_UNITS,
  ORDER_TEXT_MAX_LENGTH,
  PRODUCT_CATEGORY_MAX_LENGTH,
  PRODUCT_DESCRIPTION_MAX_LENGTH,
  PRODUCT_NAME_MAX_LENGTH,
  SKU_MAX_LENGTH,
} from './constants';

import { calculateCatalogSalePrice, catalogVariantDetailsSchema } from './catalogOptions';

const count = z.int().min(0).max(MAX_MINOR_UNITS);
const limit = z
  .string()
  .regex(/^[1-9]\d?$|^100$/)
  .transform(Number)
  .optional();
const search = z
  .string()
  .max(200)
  .refine((value) => !value.includes('\0'))
  .transform((value) => value.trim())
  .optional();

export const catalogListQuerySchema = z.strictObject({
  limit,
  q: search,
  cursor: z.uuid().optional(),
});

export const catalogVariantsQuerySchema = catalogListQuerySchema.extend({
  productId: z.uuid().optional(),
});

export const catalogProductSchema = z.strictObject({
  id: z.uuid(),
  name: z.string().min(1).max(PRODUCT_NAME_MAX_LENGTH),
  description: z.string().max(PRODUCT_DESCRIPTION_MAX_LENGTH).nullable(),
  category: z.string().max(PRODUCT_CATEGORY_MAX_LENGTH).nullable(),
  version: z.int().min(1),
});

export const catalogVariantSchema = z
  .strictObject({
    id: z.uuid(),
    productId: z.uuid(),
    productName: z.string().min(1).max(PRODUCT_NAME_MAX_LENGTH),
    sku: z.string().max(SKU_MAX_LENGTH).nullable(),
    label: z.string().max(ORDER_TEXT_MAX_LENGTH).nullable(),
    currency: z.string().regex(/^[A-Z]{3}$/),
    salePriceMinor: count,
    details: catalogVariantDetailsSchema.optional(),
    taxBasisPoints: z.int().min(0).max(BASIS_POINTS_MAX),
    onHand: count,
    reserved: count,
    available: count,
    version: z.int().min(1),
  })
  .refine(
    (value) => value.reserved <= value.onHand && value.available === value.onHand - value.reserved
  )
  .refine((value) => {
    if (!value.details) return true;
    try {
      return (
        calculateCatalogSalePrice(
          value.details.regularPriceMinor,
          value.details.discount ?? undefined
        ) === value.salePriceMinor
      );
    } catch {
      return false;
    }
  }, 'Variant detail pricing must match the effective sale price.');

export const catalogProductsPageSchema = z.strictObject({
  items: z.array(catalogProductSchema).max(100),
  cursor: z.uuid().nullable(),
});

export const catalogVariantsPageSchema = z.strictObject({
  items: z.array(catalogVariantSchema).max(100),
  cursor: z.uuid().nullable(),
});

export type CatalogListQuery = z.infer<typeof catalogListQuerySchema>;
export type CatalogVariantsQuery = z.infer<typeof catalogVariantsQuerySchema>;
