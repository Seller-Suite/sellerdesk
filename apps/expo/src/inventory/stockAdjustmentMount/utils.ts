import type { WorkspaceWriteCapabilities } from '@repo/contracts';

import type { StockAdjustmentScope, StockAdjustmentStock } from '../stockAdjustmentDraft';
import { createStockAdjustmentPermissionKey } from '../stockAdjustmentDraft';
import type { StockAdjustmentCapability } from '../stockAdjustmentSubmission/types';
import type { StockVariant } from '../stockWorkspace/types';
import { describeStockVariant } from '../stockWorkspace/utils';

let openingSerial = 0;

/** Returns an identity no earlier opening in this runtime has used, so a terminal opening is never reused. */
export function createStockAdjustmentOpenId(): string {
  openingSerial += 1;
  return `stock-adjustment-opening-${openingSerial}`;
}

/** Tags the loaded variant's authoritative figures and version for exactly this opening; undefined when no variant is loaded. */
export function createStockAdjustmentStock(
  scope: StockAdjustmentScope,
  permissions: readonly string[],
  variant: StockVariant | undefined
): StockAdjustmentStock | undefined {
  if (!variant || variant.id !== scope.variantId) return undefined;
  return {
    ...scope,
    permissionKey: createStockAdjustmentPermissionKey(permissions),
    version: variant.version,
    onHand: variant.onHand,
    reserved: variant.reserved,
    available: variant.available,
    variantLabel: `${variant.productName} · ${describeStockVariant(variant)}`,
  };
}

/** Accepts only a positive proof for this workspace; the flag being off or anything unknown yields no capability. */
export function readStockAdjustmentProof(
  capability: WorkspaceWriteCapabilities | null,
  workspaceId: string
): WorkspaceWriteCapabilities | null {
  return capability?.canAdjustStock === true && capability.workspaceId === workspaceId
    ? capability
    : null;
}

/** Tags a current server proof for this exact opening and permission set. */
export function createStockAdjustmentCapability(
  scope: StockAdjustmentScope,
  permissions: readonly string[]
): StockAdjustmentCapability {
  return {
    ...scope,
    enabled: true,
    permissionKey: createStockAdjustmentPermissionKey(permissions),
  };
}
