import { createRootSessionAuthority, type RootSessionProof } from '@/auth/rootSessionAuthority';
import type { WorkspaceSelectionReceipt } from '@/shell/selectionProof';
import { onlineManager } from '@tanstack/react-query';

/** Existing synthetic route fixtures explicitly publish the same proofs the real host requires.
 * They never bypass the production opening hook. Test auth snapshots are local fake identities;
 * a settled signed-in test fixture represents an email-verified account.
 */
export function createInboxAuthorityFixture({
  readSession,
  readWorkspace,
  readClient,
}: {
  readSession: () => {
    data?: { user?: { id?: string }; session?: { id?: string; userId?: string } } | null;
    isPending?: boolean;
    isRefetching?: boolean;
    error?: unknown;
  };
  readWorkspace: () => {
    selectedWorkspace?: { id: string; permissions: string[] };
    isSelectionReady: boolean;
  };
  readClient: () => object;
}) {
  const sessionAtom = {
    get: () => {
      const input = readSession();
      return {
        ...input,
        data: input.data
          ? { ...input.data, user: { ...input.data.user, emailVerified: true } }
          : undefined,
      };
    },
    listen: () => () => undefined,
  };
  const root = createRootSessionAuthority(sessionAtom);
  let currentRoot:
    | { proof: RootSessionProof; isCurrent: (proof: RootSessionProof | undefined) => boolean }
    | undefined;
  const isRootCurrent = (proof: RootSessionProof | undefined) => root.getSnapshot() === proof;
  let selection: WorkspaceSelectionReceipt | null = null;
  let selectionRoot: RootSessionProof | undefined;
  let generation = 0;
  function getSelection() {
    const proof = root.getSnapshot();
    const { selectedWorkspace, isSelectionReady } = readWorkspace();
    if (!isSelectionReady || !selectedWorkspace || proof.authority.kind !== 'signed-in') {
      selection = null;
      selectionRoot = undefined;
      return null;
    }
    const fingerprint = [...selectedWorkspace.permissions].sort().join(',');
    const client = readClient();
    if (
      selectionRoot !== proof ||
      !selection ||
      selection.workspaceId !== selectedWorkspace.id ||
      selection.permissionFingerprint !== fingerprint ||
      selection.authority?.client !== client
    ) {
      selectionRoot = proof;
      selection = Object.freeze({
        workspaceId: selectedWorkspace.id,
        permissionFingerprint: fingerprint,
        generation: ++generation,
        authority: { userId: proof.authority.userId, sessionId: proof.authority.sessionId, client },
      });
    }
    return selection;
  }
  let connectionGeneration = 0;
  let snapshot: number | null = null;
  let prior: boolean | undefined;
  const listeners = new Set<() => void>();
  let release: (() => void) | undefined;
  function connectionSnapshot() {
    const online = onlineManager.isOnline();
    if (online !== prior) {
      prior = online;
      connectionGeneration++;
      snapshot = online ? connectionGeneration : null;
    }
    return snapshot;
  }
  const connection = {
    getSnapshot: connectionSnapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1)
        release = onlineManager.subscribe(() => {
          connectionSnapshot();
          listeners.forEach((notify) => notify());
        });
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          release?.();
          release = undefined;
        }
      };
    },
  };
  return {
    connection,
    root() {
      const proof = root.getSnapshot();
      if (!currentRoot || currentRoot.proof !== proof)
        currentRoot = { proof, isCurrent: isRootCurrent };
      return currentRoot;
    },
    selectionProof: { getSnapshot: getSelection, subscribe: () => () => undefined },
    navigation: { isFocused: () => true, addListener: () => () => undefined },
  };
}
