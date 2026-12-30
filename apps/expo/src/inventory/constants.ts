/** First query-key segments of the private inventory reads; each is followed by the scope key. */
export const STOCK_WORKSPACE_QUERY_ROOT = 'stock-workspace';
export const INVENTORY_HISTORY_QUERY_ROOT = 'inventory-history';

/**
 * Hard-false until a stock adjustment whose response was lost can be reconciled after a reload or new tab.
 * The unresolved-attempt marker is in memory only and no server lookup exists, so a fresh key could duplicate
 * a movement that did commit. While false the Inventory route offers no adjust action and reads no capability.
 * See docs/order-management/stockAdjustmentRollout.md.
 */
export const STOCK_ADJUSTMENT_MOUNT_ENABLED = false;
