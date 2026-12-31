import {
  orderCurrencySchema,
  permissionsForRole,
  workspaceBusinessDetailsSchema,
  workspaceWriteCapabilitiesSchema,
  type WorkspaceWriteCapabilities,
} from '@repo/contracts';

import type { SessionUser, WorkspaceAccess } from '../../middleware/types';
import type { WriteCapabilitySnapshot } from './readWriteCapabilitySnapshot';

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

/**
 * Reduces what the request's authorization context claimed to what the same live snapshot still
 * grants, with currency taken from that snapshot. Any change of user, workspace, member or a lost
 * claimed permission refuses (null) so a stale grant is never advertised as a capability.
 */
export function resolveWorkspaceWriteCapabilities(
  claimed: WorkspaceAccess,
  user: Pick<SessionUser, 'id'>,
  snapshot: WriteCapabilitySnapshot | null,
  gates: WorkspaceWriteGates
): WorkspaceWriteCapabilities | null {
  if (
    !snapshot ||
    snapshot.userId !== user.id ||
    // A path UUID may be upper case while the database returns it lower case; same identifier.
    snapshot.workspaceId.toLowerCase() !== claimed.workspaceId.toLowerCase() ||
    snapshot.memberId !== claimed.memberId
  ) {
    return null;
  }
  const livePermissions = permissionsForRole(snapshot.role);
  const permissions = claimed.permissions.filter((permission) =>
    livePermissions.includes(permission)
  );
  if (permissions.length !== claimed.permissions.length) return null;
  return getWorkspaceWriteCapabilities(
    {
      workspaceId: snapshot.workspaceId,
      memberId: snapshot.memberId,
      role: snapshot.role,
      permissions,
      ...(snapshot.currency !== undefined ? { currency: snapshot.currency } : {}),
    },
    gates
  );
}
