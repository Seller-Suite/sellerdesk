import { useApiClient } from '@repo/api-client';
import type { WorkspaceWriteCapabilities } from '@repo/contracts';
import type { ReadinessMemberAuthority } from '@repo/inbox-readiness';
import { useFocusEffect } from 'expo-router';
import {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { useRootSessionDispatch } from '@/auth/rootSessionDispatch';
import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import {
  useWorkspaceWriteCapabilities,
  type CapabilityConnectionProof,
} from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import { createChannelFocusConnection } from './focusConnection';
import { isChannelSessionCoherent } from './utils';

const noSubscription = () => () => undefined;
const unavailable = () => null;

/** All actual private readiness reads must belong to one focused browser opening,
 * exact root proof, exact selection receipt and fresh canonical member proof. */
export function useChannelManageAuthority({
  enabled,
  onAccessRefused,
}: {
  enabled: boolean;
  onAccessRefused: (error: Error) => void;
}) {
  const visitId = useId();
  const [source] = useState(createChannelFocusConnection);
  useFocusEffect(
    useCallback(() => {
      source.setFocused(true);
      return () => source.setFocused(false);
    }, [source])
  );
  const client = useApiClient();
  const root = useRootSessionDispatch();
  const rootProof = root?.proof;
  const session = authClient.useSession();
  const { selectedWorkspace, isSelectionReady, selectionProof } = useWorkspaceContext();
  const receipt = useSyncExternalStore(
    selectionProof?.subscribe ?? noSubscription,
    selectionProof?.getSnapshot ?? unavailable,
    unavailable
  );
  const userId = session.data?.user.id;
  const sessionId = session.data?.session?.id;
  const fingerprint = selectedWorkspace?.permissions.slice().sort().join(',');
  const auth = rootProof?.authority;
  const renderedRootMatches = Boolean(
    rootProof?.access?.canUseWorkspace &&
    auth?.kind === 'signed-in' &&
    auth.userId === userId &&
    auth.sessionId === sessionId &&
    isChannelSessionCoherent(session)
  );
  const rootReady = renderedRootMatches && root?.isCurrent(rootProof) === true;
  const [, recheckCommittedRoot] = useReducer((epoch: number) => epoch + 1, 0);
  useLayoutEffect(() => {
    let mounted = true;
    if (renderedRootMatches && !rootReady) {
      queueMicrotask(() => {
        if (mounted && root?.isCurrent(rootProof) === true) recheckCommittedRoot();
      });
    }
    return () => {
      mounted = false;
    };
  }, [renderedRootMatches, rootReady, root, rootProof]);
  const selectionCurrent = useCallback(
    () =>
      Boolean(
        renderedRootMatches &&
        root?.isCurrent(rootProof) === true &&
        isSelectionReady &&
        receipt?.authority &&
        receipt.workspaceId === selectedWorkspace?.id &&
        receipt.permissionFingerprint === fingerprint &&
        receipt.authority.client === client &&
        receipt.authority.userId === userId &&
        receipt.authority.sessionId === sessionId &&
        selectionProof?.getSnapshot() === receipt
      ),
    [
      renderedRootMatches,
      root,
      rootProof,
      isSelectionReady,
      receipt,
      selectedWorkspace?.id,
      fingerprint,
      client,
      userId,
      sessionId,
      selectionProof,
    ]
  );
  const connection = useMemo<CapabilityConnectionProof>(
    () => ({
      subscribe(listener) {
        const stopSource = source.subscribe(listener);
        const stopSelection = selectionProof?.subscribe(listener);
        return () => {
          stopSource();
          stopSelection?.();
        };
      },
      getSnapshot: () => (selectionCurrent() ? source.getSnapshot() : null),
    }),
    [source, selectionProof, selectionCurrent]
  );
  const generation = useSyncExternalStore(
    connection.subscribe,
    connection.getSnapshot,
    unavailable
  );
  const { capability, isCurrent, error, isPending, refresh } = useWorkspaceWriteCapabilities({
    enabled: enabled && rootReady && generation !== null,
    visitId,
    connection,
    onAccessRefused,
  });
  const latestIsCurrent = useRef(isCurrent);
  useLayoutEffect(() => {
    latestIsCurrent.current = isCurrent;
  });
  // The returned checker captures the exact generation; a later focus or connection
  // cannot revive this opening even if workspace and member identifiers are identical.
  const checkCurrent = useCallback(
    (proof: WorkspaceWriteCapabilities | null) =>
      generation !== null &&
      connection.getSnapshot() === generation &&
      latestIsCurrent.current(proof),
    [generation, connection]
  );
  const authority = useMemo<ReadinessMemberAuthority>(
    () => ({
      capability: error || !rootReady || generation === null ? null : capability,
      isCurrent: checkCurrent,
    }),
    [capability, error, rootReady, generation, checkCurrent]
  );
  return { authority, error, isPending, refresh };
}
