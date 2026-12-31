// Width at which the landing uses its desktop layout, matching the lg breakpoint of its stylesheet.
export const ORDERS_SEARCH_DESKTOP_MIN_WIDTH = 1024;

export const ORDERS_SEARCH_MAX_LENGTH = 128;

// The accessible names stay the same at every width; only the visible text adapts.
export const ORDERS_SEARCH_LABELS = {
  input: 'Search orders',
  find: 'Find order',
  clear: 'Clear search',
  invalid: 'Enter at least three letters or digits.',
  placeholder: {
    desktopWithCustomer: 'Order, product, SKU, name or phone',
    desktop: 'Order, product or SKU',
    narrow: 'Search orders',
  },
  visibleFind: { desktop: 'Find order', narrow: 'Find' },
  visibleClear: { desktop: 'Clear search', narrow: 'Clear' },
} as const;
