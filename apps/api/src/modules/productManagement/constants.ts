/** The most variants one product can be created with, so a single request stays a bounded write. */
export const PRODUCT_VARIANTS_MAX = 100;

/** The unique index that makes a SKU unique within one workspace (`product_variants_idx_0`). */
export const SKU_UNIQUE_INDEX = 'product_variants_idx_0';

/** The Postgres error code for a unique violation. */
export const PG_UNIQUE_VIOLATION = '23505';

/** Namespaces the advisory lock that serialises retries of one product-create key, apart from other keyed writes. */
export const PRODUCT_CREATE_LOCK_NAMESPACE = 'product-create';

/** Tags the canonical product-create request before hashing, so the hash is specific to this operation. */
export const PRODUCT_CREATE_HASH_OPERATION = 'product.create';

export const PRODUCT_MESSAGES = {
  VALIDATION_FAILED: 'Check the product details.',
  FORBIDDEN: 'You cannot do that in this workspace.',
  SKU_CONFLICT: 'A variant with this SKU already exists in this workspace.',
  SKU_DUPLICATE_IN_REQUEST: 'Each variant needs its own SKU.',
  LABEL_REQUIRED: 'Name each variant when a product has more than one.',
  LABEL_DUPLICATE_IN_REQUEST: 'Each variant needs its own label.',
  NO_CONTROL_CHARACTERS: 'Remove control characters.',
  WRITES_DISABLED: 'Product creation is not available yet.',
  IDEMPOTENCY_CONFLICT: 'This request does not match the original.',
  IDEMPOTENCY_KEY_REQUIRED: 'Send an Idempotency-Key header of printable characters, up to 128.',
} as const;
