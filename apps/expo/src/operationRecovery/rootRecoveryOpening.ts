import {
  workspaceWriteCapabilitiesSchema,
  type OperationRecoveryKind,
  type Permission,
  type WorkspaceWriteCapabilities,
} from '@repo/contracts';
import type { ApiClient } from '@repo/api-client';

import type { RootSessionProof } from '@/auth/rootSessionAuthority';
import type { WorkspaceSelectionProof } from '@/shell/selectionProof';

import type { RecoveryOpening } from './storage';

const permissions: Readonly<Record<OperationRecoveryKind, Permission>> = {
  manual_order_create: 'orders.create',
  product_create: 'products.write',
  stock_adjustment: 'products.write',
  payment_record: 'orders.recordPayment',
  refund_record: 'orders.recordRefund',
};

export type RootRecoveryOpening = RecoveryOpening & {
  /** Status/fence still require fresh current actor permission for the attested actual kind.
   * Old mutation availability is not required to resolve an existing receipt. */
  canResolveKind: (kind: OperationRecoveryKind) => boolean;
  canPrepare: () => boolean;
};

type Root = {
  proof: RootSessionProof | undefined;
  isCurrent: (proof: RootSessionProof | undefined) => boolean;
};

type Scope = {
  root: Root;
  selection: WorkspaceSelectionProof;
  connection: { getSnapshot: () => number | null };
  client: ApiClient;
  capability: WorkspaceWriteCapabilities;
  /** The actual authoritative capability hook's retained isCurrent callback. Object equality
   * alone is insufficient; the hook binds member/read serial, focus/session and selection. */
  isCapabilityCurrent: (capability: WorkspaceWriteCapabilities) => boolean;
  isOpeningCurrent: () => boolean;
  /** An independently captured, staged registered-route admission, not the old write capability. */
  isStagedCurrent: () => boolean;
  /** Separate current new-write admission. Omitted means no new reservation or prepare. */
  isDispatchCurrent?: () => boolean;
  kind?: OperationRecoveryKind;
};

function allows(capability: WorkspaceWriteCapabilities, kind: OperationRecoveryKind) {
  return (
    capability.permissions.includes(permissions[kind]) &&
    (kind !== 'manual_order_create' || capability.canCreateOrder) &&
    (kind !== 'product_create' || capability.canCreateProduct) &&
    (kind !== 'stock_adjustment' || capability.canAdjustStock)
  );
}

/** Capture an actual monotonic root, selection, connection and fresh actor proof. A kind-less
 * restored opening can only inspect/fence the server-attested kind; it cannot prepare a new write.
 * The caller must supply the independently observed staged gate and synchronous feature lifetime
 * (focus/foreground/target); the production root deliberately never mounts this binding. */
export function captureRootRecoveryOpening({
  root,
  selection,
  connection,
  client,
  capability,
  isCapabilityCurrent,
  isOpeningCurrent,
  isStagedCurrent,
  isDispatchCurrent,
  kind,
}: Scope): RootRecoveryOpening | null {
  try {
    const original = root.proof;
    const auth = original?.authority;
    const selected = selection.getSnapshot();
    const generation = connection.getSnapshot();
    if (
      auth?.kind !== 'signed-in' ||
      !original?.access?.canUseWorkspace ||
      !selected?.authority ||
      selected.authority.userId !== auth.userId ||
      selected.authority.sessionId !== auth.sessionId ||
      selected.authority.client !== client ||
      selected.workspaceId !== capability.workspaceId ||
      !workspaceWriteCapabilitiesSchema.safeParse(capability).success ||
      (kind !== undefined && !capability.permissions.includes(permissions[kind])) ||
      selected.permissionFingerprint !== [...capability.permissions].sort().join(',') ||
      generation === null ||
      !Number.isSafeInteger(generation) ||
      generation < 0
    )
      return null;
    const capabilitySnapshot = JSON.stringify(workspaceWriteCapabilitiesSchema.parse(capability));
    const isCurrent = () => {
      try {
        return (
          root.isCurrent(original) &&
          selection.getSnapshot() === selected &&
          connection.getSnapshot() === generation &&
          isCapabilityCurrent(capability) &&
          JSON.stringify(workspaceWriteCapabilitiesSchema.parse(capability)) ===
            capabilitySnapshot &&
          isOpeningCurrent() &&
          isStagedCurrent()
        );
      } catch {
        return false;
      }
    };
    return isCurrent()
      ? Object.freeze({
          userId: auth.userId,
          sessionId: auth.sessionId,
          workspaceId: capability.workspaceId,
          memberId: capability.memberId,
          kind,
          isCurrent,
          canResolveKind: (actualKind: OperationRecoveryKind) =>
            isCurrent() && capability.permissions.includes(permissions[actualKind]),
          canPrepare: () => {
            try {
              return (
                kind !== undefined &&
                isCurrent() &&
                allows(capability, kind) &&
                isDispatchCurrent?.() === true
              );
            } catch {
              return false;
            }
          },
        })
      : null;
  } catch {
    return null;
  }
}
