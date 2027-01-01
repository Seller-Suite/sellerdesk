import { useNavigation } from 'expo-router';
import { useLayoutEffect, useMemo, useReducer, useState, useSyncExternalStore } from 'react';
import { Platform } from 'react-native';

import { useRootSessionDispatch } from '@/auth/rootSessionDispatch';
import { useNativeConnectionProof } from '@/providers/queryProvider';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import type { CapabilityConnectionProof } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import { createInboxNetworkProof } from '../lifecycle/hostProofs';
import { createInboxAppVisibilityProof } from '../lifecycle/appVisibility';

/** A retired opening is never revived by an A→B→A transition. */
export type InboxActionOpening = Readonly<{
  isCurrent: () => boolean;
  signal: AbortSignal;
}>;

type CurrentSource = {
  read: () => boolean | undefined;
  subscribe: (notify: () => void) => () => void;
};

export function createInboxOpeningGeneration(source: CurrentSource): CapabilityConnectionProof {
  let epoch = 0;
  let prior = source.read() === true;
  let snapshot = prior ? ++epoch : null;
  const listeners = new Set<() => void>();
  let release: (() => void) | undefined;
  function update(force: boolean) {
    const next = source.read() === true;
    if (force || next !== prior) {
      prior = next;
      epoch += 1;
      snapshot = next ? epoch : null;
    }
  }
  return {
    getSnapshot() {
      update(false);
      return snapshot;
    },
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) {
        release = source.subscribe(() => {
          update(true);
          listeners.forEach((notify) => notify());
        });
      }
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          release?.();
          release = undefined;
          update(true);
        }
      };
    },
  };
}

const absent = () => null;
const noop = () => () => undefined;

export function useInboxActionOpening(
  client: object,
  expected: {
    userId: string;
    sessionId: string;
    workspaceId: string;
    permissionFingerprint: string;
  }
) {
  const root = useRootSessionDispatch();
  const { selectionProof } = useWorkspaceContext();
  const navigation = useNavigation();
  const native = useNativeConnectionProof();
  const [browser] = useState(() => createInboxOpeningGeneration(createInboxNetworkProof()));
  const connection = Platform.OS === 'web' ? browser : native;
  const [visibility] = useState(() =>
    createInboxOpeningGeneration(createInboxAppVisibilityProof())
  );
  const focus = useMemo(
    () =>
      createInboxOpeningGeneration({
        read: () => navigation.isFocused(),
        subscribe(listener) {
          const blur = navigation.addListener('blur', listener);
          const focused = navigation.addListener('focus', listener);
          return () => {
            blur();
            focused();
          };
        },
      }),
    [navigation]
  );
  const connectionEpoch = useSyncExternalStore(
    connection?.subscribe ?? noop,
    connection?.getSnapshot ?? absent,
    absent
  );
  const focusEpoch = useSyncExternalStore(focus.subscribe, focus.getSnapshot, absent);
  const visibilityEpoch = useSyncExternalStore(
    visibility.subscribe,
    visibility.getSnapshot,
    absent
  );
  const selection = useSyncExternalStore(
    selectionProof?.subscribe ?? noop,
    selectionProof?.getSnapshot ?? absent,
    absent
  );
  const proof = root?.proof;
  const { userId, sessionId, workspaceId, permissionFingerprint } = expected;
  // The local controls can outlive a connection loss, never a root, selection, focus or visibility loss.
  // This proof is not used to admit requests or expose a cached roster.
  const [localRegistration, renewLocalRegistration] = useReducer((n: number) => n + 1, 0);
  const localOpening = useMemo(() => {
    const controller = new AbortController();
    const isCurrent = () =>
      Boolean(
        !controller.signal.aborted &&
        proof &&
        root?.isCurrent(proof) &&
        proof.access?.canUseWorkspace &&
        proof.authority.kind === 'signed-in' &&
        proof.authority.userId === userId &&
        proof.authority.sessionId === sessionId &&
        selection &&
        selectionProof?.getSnapshot() === selection &&
        selection.workspaceId === workspaceId &&
        selection.permissionFingerprint === permissionFingerprint &&
        selection.authority?.client === client &&
        selection.authority.userId === userId &&
        selection.authority.sessionId === sessionId &&
        focusEpoch !== null &&
        focus.getSnapshot() === focusEpoch &&
        visibilityEpoch !== null &&
        visibility.getSnapshot() === visibilityEpoch
      );
    return {
      isCurrent,
      signal: controller.signal,
      retire: () => controller.abort(),
      localRegistration,
    };
  }, [
    root,
    proof,
    selection,
    selectionProof,
    client,
    userId,
    sessionId,
    workspaceId,
    permissionFingerprint,
    focusEpoch,
    focus,
    visibilityEpoch,
    visibility,
    localRegistration,
  ]);
  useLayoutEffect(() => {
    if (localOpening.signal.aborted) {
      renewLocalRegistration();
      return;
    }
    const retire = () => {
      if (!localOpening.isCurrent()) localOpening.retire();
    };
    const releases = [
      focus.subscribe(retire),
      visibility.subscribe(retire),
      selectionProof?.subscribe(retire),
    ];
    return () => {
      localOpening.retire();
      releases.forEach((release) => release?.());
    };
  }, [localOpening, focus, visibility, selectionProof]);
  const [registration, renewRegistration] = useReducer((n: number) => n + 1, 0);
  const opening = useMemo(() => {
    const controller = new AbortController();
    const isCurrent = () =>
      Boolean(
        !controller.signal.aborted &&
        proof &&
        root?.isCurrent(proof) &&
        proof.access?.canUseWorkspace &&
        proof.authority.kind === 'signed-in' &&
        proof.authority.userId === userId &&
        proof.authority.sessionId === sessionId &&
        selection &&
        selectionProof?.getSnapshot() === selection &&
        selection.workspaceId === workspaceId &&
        selection.permissionFingerprint === permissionFingerprint &&
        selection.authority?.client === client &&
        selection.authority.userId === userId &&
        selection.authority.sessionId === sessionId &&
        connectionEpoch !== null &&
        connection?.getSnapshot() === connectionEpoch &&
        focusEpoch !== null &&
        focus.getSnapshot() === focusEpoch &&
        visibilityEpoch !== null &&
        visibility.getSnapshot() === visibilityEpoch
      );
    return { isCurrent, signal: controller.signal, retire: () => controller.abort(), registration };
  }, [
    root,
    proof,
    selection,
    selectionProof,
    client,
    userId,
    sessionId,
    workspaceId,
    permissionFingerprint,
    connectionEpoch,
    connection,
    focusEpoch,
    focus,
    visibilityEpoch,
    visibility,
    registration,
  ]);
  useLayoutEffect(() => {
    // React may replay an effect without a new render. Never revive its retired
    // controller; allocate a new exact opening and visit instead.
    if (opening.signal.aborted) {
      renewRegistration();
      return;
    }
    const retire = () => {
      if (!opening.isCurrent()) opening.retire();
    };
    const releases = [
      connection?.subscribe(retire),
      focus.subscribe(retire),
      visibility.subscribe(retire),
      selectionProof?.subscribe(retire),
    ];
    return () => {
      opening.retire();
      releases.forEach((release) => release?.());
    };
  }, [opening, connection, focus, visibility, selectionProof]);
  return { opening, localOpening, connectionReady: connectionEpoch !== null, rootProof: proof };
}
