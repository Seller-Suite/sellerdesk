import type { StockAdjustmentUncertainty } from '@/inventory/stockAdjustmentSubmission/uncertainty';

export type UncertaintyDouble = StockAdjustmentUncertainty & { reset: () => void };

/** A resettable stand-in for the runtime registry; production code has no reset. */
export function createUncertaintyDouble(): UncertaintyDouble {
  const markers = new Set<string>();
  return {
    mark: (key) => void markers.add(key),
    clear: (key) => void markers.delete(key),
    has: (key) => markers.has(key),
    reset: () => markers.clear(),
  };
}

/** The factory for `jest.mock` of the uncertainty module: the real helpers with a resettable singleton. */
export function uncertaintyModuleDouble() {
  const actual = jest.requireActual('@/inventory/stockAdjustmentSubmission/uncertainty');
  return { ...actual, stockAdjustmentUncertainty: createUncertaintyDouble() };
}

/** Clears every marker of the doubled singleton between tests. */
export function resetUncertaintyDouble(registry: StockAdjustmentUncertainty) {
  (registry as UncertaintyDouble).reset();
}
