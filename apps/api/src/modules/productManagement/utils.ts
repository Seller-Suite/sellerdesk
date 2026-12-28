import { createHash } from 'node:crypto';

import type { productVariants, products } from '@repo/database';
import { z } from 'zod';

import { PG_UNIQUE_VIOLATION, PRODUCT_CREATE_HASH_OPERATION, SKU_UNIQUE_INDEX } from './constants';
import type { CreateProductInput } from './schema';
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

/**
 * Hashes the validated request with the workspace and acting member, so only the same member can replay
 * a key. Fields are written in a fixed order with absent values as null, and variants keep request order,
 * so equal requests give equal hashes however the JSON was keyed.
 */
export function hashProductRequest(
  workspaceId: string,
  memberId: string,
  input: CreateProductInput
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        PRODUCT_CREATE_HASH_OPERATION,
        workspaceId.toLowerCase(),
        memberId.toLowerCase(),
        input.name,
        input.description ?? null,
        input.category ?? null,
        input.variants.map((variant) => [
          variant.label ?? null,
          variant.sku ?? null,
          variant.salePriceMinor,
          variant.purchasePriceMinor ?? null,
          variant.taxBasisPoints,
        ]),
      ])
    )
    .digest('hex');
}

/**
 * Puts stored variants back in the order the request listed them. Variants have no stored position, but a
 * product with several variants needs a distinct label for each, so the label identifies the request slot.
 */
export function orderVariantsLikeRequest(
  rows: (typeof productVariants.$inferSelect)[],
  input: CreateProductInput
): (typeof productVariants.$inferSelect)[] {
  const slotByLabel = new Map(
    input.variants.map((variant, index) => [(variant.label ?? '').toLowerCase(), index])
  );
  const slotOf = (row: typeof productVariants.$inferSelect) =>
    slotByLabel.get((row.label ?? '').toLowerCase()) ?? slotByLabel.size;
  return [...rows].sort((first, second) => slotOf(first) - slotOf(second));
}
