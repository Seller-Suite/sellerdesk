import type { ApiClient } from '@repo/api-client';
import type { WorkspaceWriteCapabilities } from '@repo/contracts';

import type { RootSessionProof } from '@/auth/rootSessionAuthority';
import type { RecoveryOpening } from '@/operationRecovery/storage';
import type { WorkspaceSelectionProof } from '@/shell/selectionProof';

import type { CreateOrderConnectionProof } from './types';

/** Capture the actual committed request registration, not an account/workspace string.
 * The feature host supplies its synchronous opening lease and the fresh server capability proof;
 * any root, selection, connection, permission, actor or opening replacement retires the port. */
export function captureManualOrderRecoveryOpening({
  root,
  selection,
  connection,
  client,
  capability,
  isCapabilityCurrent,
  isOpeningCurrent,
}: {
  root: {
    proof: RootSessionProof | undefined;
    isCurrent: (proof: RootSessionProof | undefined) => boolean;
  };
  selection: WorkspaceSelectionProof;
  connection: CreateOrderConnectionProof;
  client: ApiClient;
  capability: WorkspaceWriteCapabilities;
  isCapabilityCurrent: (capability: WorkspaceWriteCapabilities) => boolean;
  isOpeningCurrent: () => boolean;
}): (RecoveryOpening & { kind: 'manual_order_create' }) | null {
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
    !capability.memberId.trim() ||
    !capability.canCreateOrder ||
    !capability.permissions.includes('orders.create') ||
    selected.permissionFingerprint !== [...capability.permissions].sort().join(',') ||
    generation === null ||
    !Number.isSafeInteger(generation) ||
    generation < 0
  )
    return null;

  const isCurrent = () => {
    try {
      return (
        root.isCurrent(original) &&
        selection.getSnapshot() === selected &&
        connection.getSnapshot() === generation &&
        isCapabilityCurrent(capability) &&
        isOpeningCurrent()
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
        kind: 'manual_order_create',
        isCurrent,
      })
    : null;
}
