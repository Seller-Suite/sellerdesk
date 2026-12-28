/** The most variants one product can be created with, so a single request stays a bounded write. */
export const PRODUCT_VARIANTS_MAX = 100;

/** The unique index that makes a SKU unique within one workspace (`product_variants_idx_0`). */
export const SKU_UNIQUE_INDEX = 'product_variants_idx_0';

/** The Postgres error code for a unique violation. */
export const PG_UNIQUE_VIOLATION = '23505';

/**
 * The permission this slice proposes for catalog writes. It is NOT in `PERMISSIONS` yet: adding it
 * (granted to owner and admin) is a pre-live change to `@repo/contracts`, so until then the module
 * decides with an injected policy and never compares role names itself.
 */
export const PROPOSED_PRODUCTS_WRITE_PERMISSION = 'products.write';

export const PRODUCT_MESSAGES = {
  VALIDATION_FAILED: 'Check the product details.',
  FORBIDDEN: 'You cannot do that in this workspace.',
  SKU_CONFLICT: 'A variant with this SKU already exists in this workspace.',
  SKU_DUPLICATE_IN_REQUEST: 'Each variant needs its own SKU.',
  LABEL_REQUIRED: 'Name each variant when a product has more than one.',
  LABEL_DUPLICATE_IN_REQUEST: 'Each variant needs its own label.',
  NO_CONTROL_CHARACTERS: 'Remove control characters.',
} as const;
