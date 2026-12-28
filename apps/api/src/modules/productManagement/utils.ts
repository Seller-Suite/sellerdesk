import type { productVariants, products } from '@repo/database';
import { z } from 'zod';

import { PG_UNIQUE_VIOLATION, SKU_UNIQUE_INDEX } from './constants';
import type { PublicProduct, PublicProductVariant } from './types';

const uuidSchema = z.uuid();

/** Reports whether a value is a well-formed UUID, so a malformed actor id is refused before any query. */
export function isUuid(value: unknown): value is string {
  return uuidSchema.safeParse(value).success;
}

/** Reads a Postgres error's code and constraint name, looking through Drizzle's wrapper error. */
function readPgError(error: unknown): { code?: unknown; constraint?: unknown } {
  const wrapped = (error as { cause?: unknown } | null)?.cause ?? error;
  const source = wrapped as { code?: unknown; constraint_name?: unknown } | null;
  return { code: source?.code, constraint: source?.constraint_name };
}

/** Reports whether an error is the per-workspace SKU unique index being violated. */
export function isSkuConflict(error: unknown): boolean {
  const { code, constraint } = readPgError(error);
  return code === PG_UNIQUE_VIOLATION && constraint === SKU_UNIQUE_INDEX;
}

/** Builds one public variant from a stored row by allowlist, so cost and tenant columns cannot leak. */
function toPublicVariant(variant: typeof productVariants.$inferSelect): PublicProductVariant {
  return {
    id: variant.id,
    productId: variant.productId,
    sku: variant.sku,
    label: variant.label,
    salePriceMinor: variant.salePriceMinor,
    taxBasisPoints: variant.taxBasisPoints,
    status: variant.status,
    stock: {
      onHand: variant.onHand,
      reserved: variant.reserved,
      available: variant.onHand - variant.reserved,
    },
    version: variant.version,
    createdAt: variant.createdAt.toISOString(),
    updatedAt: variant.updatedAt.toISOString(),
  };
}

/** Builds the public product from stored rows by allowlist; the workspace id and cost prices are left out. */
export function toPublicProduct(
  product: typeof products.$inferSelect,
  variants: (typeof productVariants.$inferSelect)[],
  currency: string
): PublicProduct {
  return {
    id: product.id,
    name: product.name,
    description: product.description,
    category: product.category,
    status: product.status,
    currency,
    version: product.version,
    createdAt: product.createdAt.toISOString(),
    updatedAt: product.updatedAt.toISOString(),
    variants: variants.map(toPublicVariant),
  };
}
