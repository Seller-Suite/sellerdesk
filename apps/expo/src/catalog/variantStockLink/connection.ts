import { useState, useSyncExternalStore } from 'react';

import { createStockAdjustmentConnectionProof } from '@/inventory/stockAdjustmentMount/utils';

import type { CatalogConnectionProof } from './types';

const noSubscribe = () => () => undefined;
const unavailable = () => null;

/**
 * Reuse the browser-only monotonic connection generation already used by guarded inventory.
 * Every render owns its exact generation, so even offline→online in one tick retires it.
 * Never infer native connectivity or subscribe on the ordinary gate-off catalog path.
 */
export function useVariantStockConnection(enabled = true): CatalogConnectionProof {
  const [source] = useState(createStockAdjustmentConnectionProof);
  const generation = useSyncExternalStore(
    enabled ? source.subscribe : noSubscribe,
    enabled ? source.getSnapshot : unavailable,
    unavailable
  );
  return {
    ready: generation !== null,
    source,
    generation,
    isCurrent: () => enabled && generation !== null && source.getSnapshot() === generation,
  };
}
