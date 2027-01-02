import { useApiClient } from '@repo/api-client';
import { useFocusEffect } from 'expo-router';
import { useCallback, useLayoutEffect, useReducer, useState, useSyncExternalStore } from 'react';
import { AppState, Platform } from 'react-native';

import { useRootSessionDispatch } from '@/auth/rootSessionDispatch';
import { authClient } from '@/lib/authClient';
import { useNativeConnectionProof } from '@/providers/queryProvider';
import type { WorkspaceSelectionReceipt } from '@/shell/selectionProof';
import { useWorkspaceContext } from '@/shell/workspaceContext';

import { createStockAdjustmentConnectionProof } from './stockAdjustmentMount/utils';
import { isInventorySessionCoherent } from './utils';

const noSubscription = () => () => undefined;
const unavailable = () => null;
const sourceIds = new WeakMap<object, number>();
let nextSourceId = 0;
function sourceId(source: object) {
  if (!sourceIds.has(source)) sourceIds.set(source, ++nextSourceId);
  return sourceIds.get(source);
}

/** Native foreground is independent of navigator focus: reject unknown/background state and
 * retire an old credential even when AppState recovers before the next React commit. */
function createForegroundProof() {
  let eventActive = AppState.currentState === 'active';
  let live = false;
  let generation = 0;
  function observe() {
    const active = eventActive && AppState.currentState === 'active';
    if (active && !live) generation++;
    live = active;
    return live ? generation : null;
  }
  return {
    getSnapshot: () => (Platform.OS === 'web' ? 0 : observe()),
    subscribe(notify: () => void) {
      if (Platform.OS === 'web') return noSubscription();
      eventActive = AppState.currentState === 'active';
      observe();
      const subscription = AppState.addEventListener('change', (state) => {
        eventActive = state === 'active';
        observe();
        notify();
      });
      return () => subscription.remove();
    },
  };
}

/** Exact route focus visit: a batched blur/refocus cannot restore an old generation. */
function createFocusProof() {
  let generation = 0;
  let current: number | null = null;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => current,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setFocused(focused: boolean) {
      if (focused === (current !== null)) return;
      current = focused ? ++generation : null;
      listeners.forEach((listener) => listener());
    },
  };
}

/** A readiness gap is not a new identity; a committed different selection is, even within one batch. */
function createSelectionVisits() {
  let previous: WorkspaceSelectionReceipt | null = null;
  let serial = 0;
  return {
    observe(next: WorkspaceSelectionReceipt | null) {
      if (!next?.authority) return;
      if (
        !previous ||
        previous.workspaceId !== next.workspaceId ||
        previous.permissionFingerprint !== next.permissionFingerprint ||
        previous.authority?.userId !== next.authority.userId ||
        previous.authority?.sessionId !== next.authority.sessionId ||
        previous.authority?.client !== next.authority.client
      )
        serial++;
      previous = next;
    },
    serial: () => serial,
  };
}

/** Existing stock/history GETs only. Canonical root, selection, focus and positive physical proof
 * are required; neither a rendered workspace nor a default-online manager is authorization. */
export function useInventoryReadAdmission() {
  const client = useApiClient();
  const session = authClient.useSession();
  const root = useRootSessionDispatch();
  const proof = root?.proof;
  const { selectedWorkspace, isSelectionReady, selectionProof } = useWorkspaceContext();
  const [selectionVisits] = useState(createSelectionVisits);
  const readSelection = useCallback(() => {
    const next = selectionProof?.getSnapshot() ?? null;
    selectionVisits.observe(next);
    return next;
  }, [selectionProof, selectionVisits]);
  const subscribeSelection = useCallback(
    (notify: () => void) =>
      selectionProof?.subscribe(() => {
        readSelection();
        notify();
      }) ?? noSubscription(),
    [selectionProof, readSelection]
  );
  const selection = useSyncExternalStore(subscribeSelection, readSelection, unavailable);
  const [focusSource] = useState(createFocusProof);
  const focus = useSyncExternalStore(focusSource.subscribe, focusSource.getSnapshot, unavailable);
  useFocusEffect(
    useCallback(() => {
      focusSource.setFocused(true);
      return () => focusSource.setFocused(false);
    }, [focusSource])
  );
  const [foregroundSource] = useState(createForegroundProof);
  const foreground = useSyncExternalStore(
    foregroundSource.subscribe,
    foregroundSource.getSnapshot,
    unavailable
  );
  const [browser] = useState(createStockAdjustmentConnectionProof);
  const native = useNativeConnectionProof();
  const physical = Platform.OS === 'web' ? browser : native;
  const connection = useSyncExternalStore(
    physical?.subscribe ?? noSubscription,
    physical?.getSnapshot ?? unavailable,
    unavailable
  );
  const authority = proof?.authority;
  const userId = session.data?.user.id;
  const sessionId = session.data?.session?.id;
  const coherent = Boolean(
    isInventorySessionCoherent(session) &&
    proof?.access?.canUseWorkspace &&
    authority?.kind === 'signed-in' &&
    authority.userId === userId &&
    authority.sessionId === sessionId &&
    isSelectionReady &&
    selection?.authority &&
    selection.workspaceId === selectedWorkspace?.id &&
    selection.permissionFingerprint === selectedWorkspace?.permissions.slice().sort().join(',') &&
    selection.authority.userId === userId &&
    selection.authority.sessionId === sessionId &&
    selection.authority.client === client
  );
  const rootReady = coherent && root?.isCurrent(proof) === true;
  const [, recheckRoot] = useReducer((n: number) => n + 1, 0);
  useLayoutEffect(() => {
    let mounted = true;
    if (coherent && !rootReady) {
      queueMicrotask(() => {
        if (mounted && root?.isCurrent(proof) === true) recheckRoot();
      });
    }
    return () => {
      mounted = false;
    };
  }, [coherent, rootReady, root, proof]);
  const isCurrent = useCallback(
    () =>
      rootReady &&
      root?.isCurrent(proof) === true &&
      selectionProof?.getSnapshot() === selection &&
      focus !== null &&
      focusSource.getSnapshot() === focus &&
      foreground !== null &&
      foregroundSource.getSnapshot() === foreground &&
      connection !== null &&
      physical?.getSnapshot() === connection,
    [
      rootReady,
      root,
      proof,
      selectionProof,
      selection,
      focus,
      focusSource,
      foreground,
      foregroundSource,
      connection,
      physical,
    ]
  );
  const opening =
    isCurrent() && physical && proof && selection
      ? JSON.stringify([
          proof.epoch,
          selection.generation,
          focus,
          foreground,
          sourceId(physical),
          connection,
        ])
      : null;
  return {
    client,
    session,
    selectedWorkspace,
    opening,
    selectionVisit: selectionVisits.serial(),
    isCurrent,
  };
}
