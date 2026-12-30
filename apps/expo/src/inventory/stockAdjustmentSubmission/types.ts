import type { AdjustStockOutcome, ApiClient } from '@repo/api-client';
import type { StockAdjustmentScope, StockAdjustmentStock } from '../stockAdjustmentDraft';

/** Positive, independently established capability for this exact opening. The host derives it from a current server write-capabilities read for this opening. */
export type StockAdjustmentCapability = StockAdjustmentScope & {
  enabled: true;
  permissionKey: string;
};

export type StockAdjustmentSubmissionContext = {
  client: ApiClient;
  active: boolean;
  scope: StockAdjustmentScope;
  permissions: readonly string[];
  capability?: StockAdjustmentCapability;
  stock?: StockAdjustmentStock;
};

export type StockAdjustmentSubmissionResult =
  | { status: 'confirmed'; outcome: AdjustStockOutcome }
  | {
      status:
        | 'inactive'
        | 'busy'
        | 'invalid'
        | 'invalidKey'
        | 'denied'
        | 'stockConflict'
        | 'rejected'
        | 'ambiguous'
        | 'reconcile'
        | 'completed';
    };
