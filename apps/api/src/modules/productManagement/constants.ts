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

/** Namespaces the advisory lock that serialises retries of one stock-adjustment key, apart from other keyed writes. */
export const STOCK_ADJUST_LOCK_NAMESPACE = 'stock-adjust';

/** Tags the canonical stock-adjustment request before hashing, so the hash is specific to this operation. */
export const STOCK_ADJUST_HASH_OPERATION = 'stock.adjust';

/** The route segment under a variant that records one manual stock adjustment. */
export const STOCK_ADJUSTMENTS_SEGMENT = 'stock-adjustments';

/** The movement kind a manual stock adjustment is stored as. */
export const STOCK_ADJUSTMENT_KIND = 'adjustment';

/** Matches an email address or a run of ten or more digits (phone-like, with common separators). */
export const CONTACT_DETAIL_PATTERN = /\S+@\S+|(?:\d[\s().-]*){10,}/;

export const PRODUCT_MESSAGES = {
  VALIDATION_FAILED: 'Check the product details.',
  FORBIDDEN: 'You cannot do that in this workspace.',
  SKU_CONFLICT: 'A variant with this SKU already exists in this workspace.',
  SKU_DUPLICATE_IN_REQUEST: 'Each variant needs its own SKU.',
  LABEL_REQUIRED: 'Name each variant when a product has more than one.',
  LABEL_DUPLICATE_IN_REQUEST: 'Each variant needs its own label.',
  NO_CONTROL_CHARACTERS: 'Remove control characters.',
  WRITES_DISABLED: 'Product creation is not available yet.',
  STOCK_WRITES_DISABLED: 'Stock adjustment is not available yet.',
  VARIANT_NOT_FOUND: 'This product variant was not found.',
  VARIANT_ARCHIVED: 'Stock cannot be adjusted for an archived product or variant.',
  STOCK_CONFLICT: 'The stock change could not be applied.',
  STOCK_BELOW_RESERVED: 'Stock on hand cannot drop below what is reserved for orders.',
  STOCK_OVERFLOW: 'Stock on hand would exceed the maximum.',
  QUANTITY_NONZERO: 'Enter a whole number other than zero.',
  NO_CONTACT_DETAILS: 'Leave contact details out of the reason.',
  IDEMPOTENCY_CONFLICT: 'This request does not match the original.',
  IDEMPOTENCY_KEY_REQUIRED: 'Send an Idempotency-Key header of printable characters, up to 128.',
} as const;
