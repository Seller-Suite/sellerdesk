/** The existing catalog variant query accepts up to 200 search characters and at most 100 rows. */
export const PRODUCT_PICKER_PAGE_SIZE = 25;
export const PRODUCT_PICKER_SEARCH_MAX = 200;

export const PRODUCT_PICKER_STRINGS = {
  heading: 'Add a product',
  searchLabel: 'Search products, variants or SKUs',
  searchPlaceholder: 'Product name, variant or SKU',
  search: 'Search',
  searchPending: 'Search to update the results.',
  invalidSearch: 'Enter up to 200 characters without null characters.',
  loading: 'Loading products…',
  empty: 'No matching products or variants.',
  failed: 'Products could not be loaded. Try again.',
  denied: 'You do not have access to select products for an order in this workspace.',
  accessLost: 'Product access is no longer available. Refresh your workspace access.',
  retry: 'Try again',
  next: 'Next results',
  first: 'First results',
  defaultVariant: 'Default variant',
  outOfStock: 'Out of stock',
} as const;
