import { onlineManager } from '@tanstack/react-query';
import { useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { AppState, Platform } from 'react-native';

import { useNativeConnectionProof } from '@/providers/queryProvider';
import type { NativeConnectionProof } from '@/providers/types';
import type { WorkspaceSelectionProof, WorkspaceSelectionReceipt } from '@/shell/selectionProof';

const unavailable = () => null;
const absent = () => () => undefined;
let nextVisit = 0;
export function newTeamVisitId() {
  return `team-visit-${++nextVisit}`;
}

/** One local committed route/focus/visibility/network authority. Unknown native or browser state
 * never opens a private read. Every actual transition, including a batched ABA, retires the prior epoch. */
export function createSettingsRouteConnection(native: NativeConnectionProof | null = null) {
  const listeners = new Set<() => void>();
  let focused = false,
    focusEpoch = 0,
    connectionEpoch = 0;
  let lastVisible = false,
    lastNetwork: number | null = null;
  let cleanup: (() => void) | undefined;
  const visible = () =>
    Platform.OS === 'web'
      ? typeof document !== 'undefined' &&
        document.visibilityState === 'visible' &&
        typeof document.hasFocus === 'function' &&
        document.hasFocus()
      : AppState.currentState === 'active';
  const network = () =>
    Platform.OS === 'web'
      ? typeof navigator !== 'undefined' && navigator.onLine === true && onlineManager.isOnline()
        ? 0
        : null
      : (native?.getSnapshot() ?? null);
  function observe(forceVisibility = false, forceNetwork = false) {
    const nowVisible = visible();
    const nowNetwork = network();
    if (forceVisibility || nowVisible !== lastVisible) {
      lastVisible = nowVisible;
      focusEpoch++;
      connectionEpoch++;
    }
    if (forceNetwork || nowNetwork !== lastNetwork) {
      lastNetwork = nowNetwork;
      connectionEpoch++;
    }
  }
  const notify = () => [...listeners].forEach((listener) => listener());
  const onVisibility = () => {
    observe(true, false);
    notify();
  };
  const onNetwork = () => {
    observe(false, true);
    notify();
  };
  const getFocus = () => {
    observe();
    return focused && lastVisible ? focusEpoch : null;
  };
  const getSnapshot = () => {
    observe();
    return focused && lastVisible && lastNetwork !== null && onlineManager.isOnline()
      ? connectionEpoch
      : null;
  };
  function subscribe(listener: () => void) {
    listeners.add(listener);
    if (!cleanup) {
      const stopOnline = onlineManager.subscribe(onNetwork);
      const stopNative = Platform.OS === 'web' ? undefined : native?.subscribe(onNetwork);
      const stopApp =
        Platform.OS === 'web' ? undefined : AppState.addEventListener('change', onVisibility);
      if (Platform.OS === 'web') {
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function')
          document.addEventListener('visibilitychange', onVisibility);
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
          window.addEventListener('online', onNetwork);
          window.addEventListener('offline', onNetwork);
          window.addEventListener('focus', onVisibility);
          window.addEventListener('blur', onVisibility);
        }
      }
      cleanup = () => {
        stopOnline();
        stopNative?.();
        stopApp?.remove();
        if (Platform.OS === 'web') {
          if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function')
            document.removeEventListener('visibilitychange', onVisibility);
          if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
            window.removeEventListener('online', onNetwork);
            window.removeEventListener('offline', onNetwork);
            window.removeEventListener('focus', onVisibility);
            window.removeEventListener('blur', onVisibility);
          }
        }
      };
    }
    return () => {
      listeners.delete(listener);
      if (!listeners.size) {
        cleanup?.();
        cleanup = undefined;
        focusEpoch++;
        connectionEpoch++;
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
      connectionEpoch++;
      observe();
      notify();
    },
    get nativeSupported() {
      return Platform.OS === 'web' || native !== null;
    },
  };
}
export function useSettingsReadConnection() {
  const native = useNativeConnectionProof();
  const source = useMemo(() => createSettingsRouteConnection(native), [native]);
  const focus = useSyncExternalStore(source.connection.subscribe, source.getFocus, unavailable);
  useFocusEffect(
    useCallback(() => {
      source.setFocused(true);
      return () => source.setFocused(false);
    }, [source])
  );
  return { source, focus };
}

function sameSelection(a: WorkspaceSelectionReceipt | null, b: WorkspaceSelectionReceipt) {
  return (
    a?.workspaceId === b.workspaceId &&
    a.permissionFingerprint === b.permissionFingerprint &&
    a.authority?.client === b.authority?.client &&
    a.authority?.userId === b.authority?.userId &&
    a.authority?.sessionId === b.authority?.sessionId
  );
}
/** Only a different committed semantic identity begins another visit. A temporary null selection
 * or same-auth reconnect does not discard the prior refusal; A→B→A events are each observed. */
export function createTeamSelectionVisit(proof: WorkspaceSelectionProof | undefined) {
  let prior: WorkspaceSelectionReceipt | null = null;
  let generation = 0;
  function observe() {
    const next = proof?.getSnapshot();
    if (next?.authority && !sameSelection(prior, next)) {
      prior = next;
      generation++;
    }
    return generation;
  }
  return {
    getSnapshot: observe,
    subscribe(notify: () => void) {
      return (
        proof?.subscribe(() => {
          observe();
          notify();
        }) ?? absent()
      );
    },
  };
}
