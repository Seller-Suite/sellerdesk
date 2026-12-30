import type { StockAdjustmentScope } from '../stockAdjustmentDraft';

/** Opaque key for one account, workspace and variant; it carries no session, client, quantity, reason or idempotency key. */
export function createStockAdjustmentMarkerKey({
  userId,
  workspaceId,
  variantId,
}: Pick<StockAdjustmentScope, 'userId' | 'workspaceId' | 'variantId'>): string {
  return JSON.stringify([userId, workspaceId, variantId]);
}

/**
 * Runtime-lifetime record of adjustments whose outcome is unknown. It outlives routes, sessions and clients,
 * so a replaced screen cannot start a duplicate adjustment. No lookup endpoint exists to verify a movement,
 * so only a definitive server answer or an app restart clears a marker. There is deliberately no reset;
 * tests substitute a resettable double for the singleton.
 */
export function createStockAdjustmentUncertainty() {
  const markers = new Set<string>();
  return {
    /** Records that an adjustment for this key may have committed. */
    mark: (key: string) => void markers.add(key),
    /** Removes the marker after a definitive server answer for the attempt. */
    clear: (key: string) => void markers.delete(key),
    has: (key: string) => markers.has(key),
  };
}

export type StockAdjustmentUncertainty = ReturnType<typeof createStockAdjustmentUncertainty>;

/** The single registry for this JavaScript runtime. */
export const stockAdjustmentUncertainty = createStockAdjustmentUncertainty();
