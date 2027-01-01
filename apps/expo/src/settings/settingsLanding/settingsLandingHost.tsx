import { ApiError, useApiClient } from '@repo/api-client';
import { onlineManager } from '@tanstack/react-query';
import { useFocusEffect } from 'expo-router';
import {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useReducer,
  useState,
  useSyncExternalStore,
} from 'react';
import { Platform } from 'react-native';

import { useRootSessionDispatch } from '@/auth/rootSessionDispatch';
import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { useWorkspaceWriteCapabilities } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import { SettingsLandingScreen } from './settingsLandingScreen';
import type { SettingsMembershipNotice } from './types';

const noSubscription = () => () => undefined;
const unavailable = () => null;

/** Local read authority for one mounted landing. Browser events and route focus are observed
 * synchronously, so even a batched loss/recovery cannot revive a retained proof. */
export function createSettingsLandingConnection() {
  const listeners = new Set<() => void>();
  let focused = false;
  let focusEpoch = 0;
  let connectionEpoch = 0;
  let removeNetworkListeners: (() => void) | undefined;
  function retireNetwork() {
    connectionEpoch++;
    listeners.forEach((listener) => listener());
  }
  const getFocus = () => (focused ? focusEpoch : null);
  const getSnapshot = () =>
    focused &&
    Platform.OS === 'web' &&
    typeof navigator !== 'undefined' &&
    navigator.onLine === true &&
    onlineManager.isOnline()
      ? connectionEpoch
      : null;
  function subscribe(listener: () => void) {
    listeners.add(listener);
    if (!removeNetworkListeners) {
      const stop = onlineManager.subscribe(retireNetwork);
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('online', retireNetwork);
        window.addEventListener('offline', retireNetwork);
      }
      removeNetworkListeners = () => {
        stop();
        if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
          window.removeEventListener('online', retireNetwork);
          window.removeEventListener('offline', retireNetwork);
        }
      };
    }
    return () => {
      listeners.delete(listener);
      if (!listeners.size) {
        removeNetworkListeners?.();
        removeNetworkListeners = undefined;
      }
    };
  }
  return {
    getFocus,
    connection: { getSnapshot, subscribe },
    setFocused(next: boolean) {
      if (focused === next) return;
      focused = next;
      focusEpoch++;
      retireNetwork();
    },
  };
}

/** Retry only transient transport/server errors, not an access refusal or inconsistent proof. */
function isRetryableMembershipError(error: unknown) {
  return (
    error instanceof TypeError ||
    (error instanceof ApiError && (error.status === 429 || error.status >= 500))
  );
}

/** Actual /settings entry point. Never infer membership from the selected business list alone.
 * The existing authoritative no-store capability reader supplies current membership and grants.
 * No capability gate enables a write here; destinations independently enforce their own access. */
export function SettingsLandingHost() {
  const root = useRootSessionDispatch();
  const rootProof = root?.proof;
  const session = authClient.useSession();
  const client = useApiClient();
  const { selectedWorkspace, isSelectionReady, selectionProof } = useWorkspaceContext();
  const receipt = useSyncExternalStore(
    selectionProof?.subscribe ?? noSubscription,
    selectionProof?.getSnapshot ?? unavailable,
    unavailable
  );
  const [source] = useState(createSettingsLandingConnection);
  const focus = useSyncExternalStore(source.connection.subscribe, source.getFocus, unavailable);
  useFocusEffect(
    useCallback(() => {
      source.setFocused(true);
      return () => source.setFocused(false);
    }, [source])
  );

  const userId = session.data?.user?.id;
  const sessionId = session.data?.session?.id;
  const authority = rootProof?.authority;
  const renderedRootMatches = Boolean(
    root &&
    rootProof &&
    rootProof.access?.canUseWorkspace &&
    authority?.kind === 'signed-in' &&
    authority.userId === userId &&
    authority.sessionId === sessionId &&
    session.data?.session?.userId === userId &&
    !session.isPending &&
    !session.isRefetching &&
    !session.error
  );
  const rootReady = renderedRootMatches && root?.isCurrent(rootProof) === true;
  const [, recheckCommittedRoot] = useReducer((epoch: number) => epoch + 1, 0);
  useLayoutEffect(() => {
    // RootSessionRoutes publishes its request registration in the parent layout effect. A child
    // can see the new rendered proof before that effect has committed. On native or without a
    // selected workspace there may be no connection/selection event to trigger another render.
    // Recheck only this exact proof after the parent commit; no optimistic authorization.
    let mounted = true;
    if (renderedRootMatches && !rootReady) {
      queueMicrotask(() => {
        if (mounted && root?.isCurrent(rootProof) === true) recheckCommittedRoot();
      });
    }
    return () => {
      mounted = false;
    };
  }, [renderedRootMatches, root, rootProof, rootReady]);
  const hasCurrentRoot = () => rootReady && root?.isCurrent(rootProof) === true;
  const isNavigationCurrent = () =>
    hasCurrentRoot() &&
    focus !== null &&
    source.getFocus() === focus &&
    (selectionProof?.getSnapshot() ?? null) === receipt;

  const permissionFingerprint = selectedWorkspace?.permissions.slice().sort().join(',');
  const privateReady = Boolean(
    isNavigationCurrent() &&
    isSelectionReady &&
    receipt?.authority &&
    receipt.workspaceId === selectedWorkspace?.id &&
    receipt.permissionFingerprint === permissionFingerprint &&
    receipt.authority.userId === userId &&
    receipt.authority.sessionId === sessionId &&
    receipt.authority.client === client
  );
  // The synchronous source closes a retained proof at root retirement as well as native/offline/focus
  // loss. The canonical reader also subscribes directly to the SDK atom and selection controller.
  const connection = useMemo(
    () => ({
      subscribe: source.connection.subscribe,
      getSnapshot: () =>
        root?.isCurrent(rootProof) === true ? source.connection.getSnapshot() : null,
    }),
    [root, rootProof, source]
  );
  const generation = useSyncExternalStore(
    connection.subscribe,
    connection.getSnapshot,
    unavailable
  );
  const visitId = useId();
  // Keep this hook mounted for the whole landing visit so an actual late refusal stays latched
  // through temporary offline/root/selection retirement rather than being forgotten on remount.
  const access = useWorkspaceWriteCapabilities({
    enabled: privateReady,
    visitId,
    connection,
  });
  const isPrivateCurrent = () =>
    privateReady &&
    isNavigationCurrent() &&
    generation !== null &&
    connection.getSnapshot() === generation;
  const actorProof = {
    capability: isPrivateCurrent() ? access.capability : null,
    isCurrent: (proof: typeof access.capability) => isPrivateCurrent() && access.isCurrent(proof),
  };

  const retryRender = {};
  const retryRegistration = useRef<object | null>(null);
  useLayoutEffect(() => {
    retryRegistration.current = retryRender;
    return () => {
      if (retryRegistration.current === retryRender) retryRegistration.current = null;
    };
  });
  let membershipNotice: SettingsMembershipNotice | undefined;
  if (Platform.OS !== 'web') membershipNotice = { kind: 'unsupported' };
  else if (generation === null) membershipNotice = { kind: 'offline' };
  else if (access.isPending) membershipNotice = { kind: 'checking' };
  else if (isPrivateCurrent() && isRetryableMembershipError(access.error)) {
    membershipNotice = {
      kind: 'unavailable',
      retry: () => {
        if (retryRegistration.current !== retryRender || !isPrivateCurrent()) return;
        retryRegistration.current = null;
        void access.refresh();
      },
    };
  }
  return (
    <SettingsLandingScreen
      actorProof={actorProof}
      hostReady={rootReady && focus !== null}
      isNavigationCurrent={isNavigationCurrent}
      membershipNotice={membershipNotice}
    />
  );
}
