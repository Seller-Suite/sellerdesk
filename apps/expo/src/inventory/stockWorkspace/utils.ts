import { STOCK_SEARCH_MAX_LENGTH } from './constants';
import type { LoadedStockSummary, StockFilter, StockVariant } from './types';

/** Trims the search and flags text the server would reject (NUL or over-long). */
export function normalizeStockSearch(raw: string): { value: string; valid: boolean } {
  const value = raw.trim();
  return { value, valid: !value.includes('\0') && value.length <= STOCK_SEARCH_MAX_LENGTH };
}

/** Keeps loaded variants matching the stock filter, based only on server-supplied counts. */
export function filterStockVariants(variants: StockVariant[], filter: StockFilter): StockVariant[] {
  if (filter === 'outOfStock') return variants.filter((variant) => variant.available === 0);
  if (filter === 'reserved') return variants.filter((variant) => variant.reserved > 0);
  return variants;
}

/** Counts loaded variants by stock state without summing units across pages. */
export function summarizeLoadedStock(variants: StockVariant[]): LoadedStockSummary {
  return {
    loadedVariants: variants.length,
    outOfStockVariants: variants.filter((variant) => variant.available === 0).length,
    reservedVariants: variants.filter((variant) => variant.reserved > 0).length,
  };
}

/** Finds the selected variant in the current results so detail never shows a stale snapshot. */
export function resolveSelectedVariant(
  variants: StockVariant[],
  selectedId: string | undefined
): StockVariant | undefined {
  return selectedId ? variants.find((variant) => variant.id === selectedId) : undefined;
}

/** Display name for a variant, using the server label or a truthful default. */
export function describeStockVariant(variant: StockVariant): string {
  return variant.label || 'Default variant';
}

/** Visible SKU text for a variant, or a clear not-provided state when it has none. */
export function describeStockSku(variant: StockVariant): string {
  return variant.sku ? `SKU: ${variant.sku}` : 'No SKU';
}

/** One spoken summary of a row: name, variant, stock counts, then SKU or No SKU. */
export function describeStockRow(variant: StockVariant): string {
  return `${variant.productName}, ${describeStockVariant(variant)}. On hand ${variant.onHand}, reserved ${variant.reserved}, available ${variant.available}, ${describeStockSku(variant)}`;
}
