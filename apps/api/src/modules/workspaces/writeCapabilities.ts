import {
  orderCurrencySchema,
  workspaceBusinessDetailsSchema,
  workspaceWriteCapabilitiesSchema,
  type WorkspaceWriteCapabilities,
} from '@repo/contracts';

import type { WorkspaceAccess } from '../../middleware/types';

/** The same immutable startup gate values passed to the existing write routers. */
export type WorkspaceWriteGates = Readonly<{
  orderCreateEnabled: boolean;
  /** Independent and default-off: the shared order-write gate alone never opens manual order creation. */
  manualOrderCreateEnabled: boolean;
  catalogWritesEnabled: boolean;
  stockAdjustEnabled: boolean;
}>;

/** A caller that does not inject the runtime gates cannot advertise live writes. */
export const WRITE_GATES_DISABLED: WorkspaceWriteGates = {
  orderCreateEnabled: false,
  manualOrderCreateEnabled: false,
  catalogWritesEnabled: false,
  stockAdjustEnabled: false,
};

/** Manual order creation needs its own gate and the shared order-write gate; either one off closes it. */
export function isManualOrderCreateOpen(gates: WorkspaceWriteGates): boolean {
  return gates.manualOrderCreateEnabled === true && gates.orderCreateEnabled === true;
}

/**
 * Reports endpoint-level availability for an already verified workspace membership, not a guarantee
 * that a particular draft, customer, variant or later request will be accepted. Currency support is
 * needed for monetary create operations, not signed stock adjustment. Missing/corrupt facts fail closed.
 */
export function getWorkspaceWriteCapabilities(
  workspace: WorkspaceAccess,
  gates: WorkspaceWriteGates
): WorkspaceWriteCapabilities | null {
  const currency = workspaceBusinessDetailsSchema.shape.currency.safeParse(workspace.currency);
  const validCurrency = currency.success && currency.data === workspace.currency;
  const supportsMonetaryCreate =
    validCurrency && orderCurrencySchema.safeParse(workspace.currency).success;
  const canWriteCatalog =
    gates.catalogWritesEnabled === true &&
    validCurrency &&
    workspace.permissions.includes('products.write');
  const response = workspaceWriteCapabilitiesSchema.safeParse({
    workspaceId: workspace.workspaceId,
    memberId: workspace.memberId,
    currency: validCurrency ? currency.data : null,
    permissions: workspace.permissions,
    canCreateOrder:
      isManualOrderCreateOpen(gates) &&
      supportsMonetaryCreate &&
      workspace.permissions.includes('orders.create'),
    canCreateProduct: canWriteCatalog && supportsMonetaryCreate,
    // Its own gate: product creation being on never makes stock adjustment available.
    canAdjustStock:
      gates.stockAdjustEnabled === true &&
      validCurrency &&
      workspace.permissions.includes('products.write'),
  });
  return response.success ? response.data : null;
}
