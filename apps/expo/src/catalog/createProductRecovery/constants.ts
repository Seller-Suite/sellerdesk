/** The recovery kind the server registers for a product create. */
export const PRODUCT_RECOVERY_KIND = 'product_create';

/** Must stay equal to the server's PRODUCT_CREATE_HASH_OPERATION; a parity test compares the two hashes. */
export const PRODUCT_CREATE_HASH_OPERATION = 'product.create';

/** Marker the server appends for catalog bodies; bodies without options or a regular price omit it. */
export const PRODUCT_CATALOG_HASH_MARKER = 'catalog-v1';

export const PRODUCT_RECOVERY_MESSAGES = {
  unavailable: 'Product creation is unavailable for this workspace.',
  unconfirmed:
    "We couldn't confirm this product. It may already be saved, so check its status before creating another.",
  pending: 'The previous request is still waiting for confirmation. Check again in a moment.',
  unknown:
    "This request can't be confirmed yet. It may belong to another account or device, or it never reached the server. Try again later or sign in as the original member.",
  committed: 'The previous product was saved. Check the catalog before creating another.',
  discarded: 'The previous request was cancelled and nothing was created.',
  skuConflict: 'This SKU is already in use. Choose another SKU.',
  rejected: 'Check the product details and try again.',
} as const;
