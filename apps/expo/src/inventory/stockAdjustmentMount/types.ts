import type { ApiClient } from '@repo/api-client';

import type { CapabilityConnectionProof } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import type { createStockAdjustmentSubmission } from '../stockAdjustmentSubmission/stockAdjustmentSubmission';

/** The long-lived coordinator; the Inventory screen owns one per authenticated scope. */
export type StockAdjustmentOwner = ReturnType<typeof createStockAdjustmentSubmission>;

/**
 * What the Inventory screen supplies to enable the guarded adjustment flow. `connection` is the authoritative host
 * connectivity proof the canonical capability reader requires; without a known, current connection no proof exists.
 */
export type StockAdjustmentHost = {
  owner: StockAdjustmentOwner;
  connection: CapabilityConnectionProof;
};

/** The authenticated identity one opening is bound to. */
export type StockAdjustmentIdentity = {
  client: ApiClient;
  userId: string;
  sessionId: string;
  workspaceId: string;
  permissions: readonly string[];
};
