import { useApiClient } from '@repo/api-client';
import { useSyncExternalStore } from 'react';

import { useRootSessionDispatch } from '@/auth/rootSessionDispatch';
import { useWorkspaceContext } from '@/shell/workspaceContext';

const noSubscribe = () => () => undefined;
const noSnapshot = () => null;

/**
 * Captures the real root and workspace selection opening. Each check uses the same immutable
 * receipts, not the latest selected ID alone, so a batched A→B→A cannot re-admit an old handler.
 * A missing provider or a standalone selection is not authority.
 */
export function useVariantStockAdmission(
  enabled: boolean,
  userId: string | undefined,
  sessionId: string | undefined
) {
  const root = useRootSessionDispatch();
  const client = useApiClient();
  const { selectedWorkspace, isSelectionReady, selectionProof } = useWorkspaceContext();
  const receipt = useSyncExternalStore(
    enabled ? (selectionProof?.subscribe ?? noSubscribe) : noSubscribe,
    enabled ? (selectionProof?.getSnapshot ?? noSnapshot) : noSnapshot,
    noSnapshot
  );
  const proof = root?.proof;
  const authority = proof?.authority;
  const permissionFingerprint = selectedWorkspace?.permissions.slice().sort().join(',');
  const matches =
    enabled &&
    isSelectionReady &&
    authority?.kind === 'signed-in' &&
    authority.userId === userId &&
    authority.sessionId === sessionId &&
    proof?.access?.canUseWorkspace === true &&
    receipt !== null &&
    receipt.workspaceId === selectedWorkspace?.id &&
    receipt.permissionFingerprint === permissionFingerprint &&
    receipt.authority?.userId === authority.userId &&
    receipt.authority.sessionId === authority.sessionId &&
    receipt.authority.client === client;
  return {
    opening: matches ? JSON.stringify([proof.epoch, receipt.generation]) : null,
    isCurrent: () =>
      Boolean(
        matches && proof && root?.isCurrent(proof) && selectionProof?.getSnapshot() === receipt
      ),
  };
}
