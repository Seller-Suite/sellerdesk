import { useApiClient } from '@repo/api-client';
import { useFocusEffect } from 'expo-router';
import {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useState,
  useSyncExternalStore,
} from 'react';
import { Platform } from 'react-native';

import { useRootSessionDispatch } from '@/auth/rootSessionDispatch';
import { authClient } from '@/lib/authClient';
import { useNativeConnectionProof } from '@/providers/queryProvider';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { useWorkspaceWriteCapabilities } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import { createOrderConnectionProof } from '../createOrderEntry/connection';

const unavailable = () => null;
const noSubscribe = () => () => undefined;
const memberProofIds = new WeakMap<object, number>();
let nextMemberProofId = 0;
function memberProofId(member: object) {
  if (!memberProofIds.has(member)) memberProofIds.set(member, ++nextMemberProofId);
  return memberProofIds.get(member);
}

/** A focus loss observed before React commits must retire the old opening permanently. */
function createFocusProof() {
  let generation = 0;
  let current: number | null = null;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => current,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setFocused(focused: boolean) {
      if (focused === (current !== null)) return;
      current = focused ? ++generation : null;
      listeners.forEach((listener) => listener());
    },
  };
}

/** Orders remains read-only. A canonical member receipt authorizes the directory read,
 * never a write: no gate flags are used. All authority is rechecked at event/response time. */
export function useOrderDirectoryAdmission() {
  const root = useRootSessionDispatch();
  const proof = root?.proof;
  const authority = proof?.authority;
  const session = authClient.useSession();
  const client = useApiClient();
  const { selectedWorkspace, isSelectionReady, selectionProof } = useWorkspaceContext();
  const selection = useSyncExternalStore(
    selectionProof?.subscribe ?? noSubscribe,
    selectionProof?.getSnapshot ?? unavailable,
    unavailable
  );
  const [focusSource] = useState(createFocusProof);
  const focus = useSyncExternalStore(focusSource.subscribe, focusSource.getSnapshot, unavailable);
  useFocusEffect(
    useCallback(() => {
      focusSource.setFocused(true);
      return () => focusSource.setFocused(false);
    }, [focusSource])
  );

  const native = useNativeConnectionProof();
  const physical = Platform.OS === 'web' ? createOrderConnectionProof : native;
  const connectionGeneration = useSyncExternalStore(
    physical?.subscribe ?? noSubscribe,
    physical?.getSnapshot ?? unavailable,
    unavailable
  );
  const workspaceId = selectedWorkspace?.id;
  const permissions = selectedWorkspace?.permissions;
  const fingerprint = permissions?.slice().sort().join(',');
  const userId = session.data?.user?.id;
  const sessionId = session.data?.session?.id;
  const coherent = Boolean(
    authority?.kind === 'signed-in' &&
    proof?.access?.canUseWorkspace &&
    authority.userId === userId &&
    authority.sessionId === sessionId &&
    session.data?.session?.userId === userId &&
    !session.isPending &&
    !session.isRefetching &&
    !session.error &&
    isSelectionReady &&
    selection &&
    workspaceId &&
    selection.workspaceId === workspaceId &&
    selection.permissionFingerprint === fingerprint &&
    selection.authority?.userId === userId &&
    selection.authority.sessionId === sessionId &&
    selection.authority.client === client
  );
  const rootCurrent = Boolean(coherent && root?.isCurrent(proof));
  const [, recheckRoot] = useReducer((epoch: number) => epoch + 1, 0);
  useLayoutEffect(() => {
    // A child can see the new root proof before the parent's layout effect commits it.
    let mounted = true;
    if (coherent && !rootCurrent) {
      queueMicrotask(() => {
        if (mounted && root?.isCurrent(proof)) recheckRoot();
      });
    }
    return () => {
      mounted = false;
    };
  }, [coherent, rootCurrent, root, proof]);

  const connection = useMemo(
    () => ({
      subscribe(notify: () => void) {
        const stopFocus = focusSource.subscribe(notify);
        const stopNetwork = physical?.subscribe(notify);
        return () => {
          stopFocus();
          stopNetwork?.();
        };
      },
      getSnapshot() {
        return root?.isCurrent(proof) &&
          focus !== null &&
          focusSource.getSnapshot() === focus &&
          connectionGeneration !== null &&
          physical?.getSnapshot() === connectionGeneration
          ? connectionGeneration
          : null;
      },
    }),
    [root, proof, focusSource, focus, physical, connectionGeneration]
  );
  const baseCurrent = () =>
    rootCurrent &&
    root?.isCurrent(proof) === true &&
    selectionProof?.getSnapshot() === selection &&
    connection.getSnapshot() !== null;

  const visitId = useId();
  const access = useWorkspaceWriteCapabilities({
    enabled: baseCurrent() && permissions?.includes('orders.read') === true,
    visitId,
    connection,
  });
  const member = access.capability;
  const memberMatches =
    member !== null &&
    member.workspaceId === workspaceId &&
    member.permissions.slice().sort().join(',') === fingerprint;
  const opening =
    memberMatches && baseCurrent()
      ? JSON.stringify([
          proof?.epoch,
          selection?.generation,
          focus,
          connectionGeneration,
          member.memberId,
          memberProofId(member),
        ])
      : null;
  return {
    opening,
    ready: rootCurrent,
    connectionUnavailable: rootCurrent && focus !== null && connectionGeneration === null,
    error: access.error,
    retry() {
      if (baseCurrent()) void access.refresh();
    },
    isCurrent: () => opening !== null && baseCurrent() && access.isCurrent(member),
  };
}
