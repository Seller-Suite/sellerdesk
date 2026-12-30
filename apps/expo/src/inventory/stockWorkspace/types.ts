import type { CatalogVariantsPage } from '@repo/api-client';

import type { STOCK_FILTERS } from './constants';

export type StockVariant = CatalogVariantsPage['items'][number];

export type StockFilter = (typeof STOCK_FILTERS)[number]['key'];

/** Counts over the variants loaded so far; never sums units and never implies a workspace total. */
export type LoadedStockSummary = {
  loadedVariants: number;
  outOfStockVariants: number;
  reservedVariants: number;
};

/** Optional downstream callbacks; an action is rendered only when its callback is supplied. */
export type StockWorkspaceActions = {
  onAdjustStock?: (variant: StockVariant) => void;
  onViewHistory?: (variant: StockVariant) => void;
};
