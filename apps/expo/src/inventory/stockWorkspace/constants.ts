/** Longest literal search text the catalog variants endpoint accepts. */
export const STOCK_SEARCH_MAX_LENGTH = 200;

/** Upper bound on variants held in the list; beyond it the seller must narrow the search. */
export const MAX_LOADED_STOCK_VARIANTS = 500;

/** Also bound page count when a cursor yields duplicate rows. */
export const MAX_STOCK_PAGES = 20;

/** Filters applied to already-loaded rows only; labels never imply a workspace-wide result. */
export const STOCK_FILTERS = [
  { key: 'all', label: 'All loaded' },
  { key: 'outOfStock', label: 'Out of stock' },
  { key: 'reserved', label: 'Has reserved' },
] as const;

export const STOCK_LIST_LABEL = 'Stock variants';
