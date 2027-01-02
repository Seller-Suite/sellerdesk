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
import type { WorkspaceSelectionReceipt } from '@/shell/selectionProof';
import {
  useWorkspaceWriteCapabilities,
  type CapabilityConnectionProof,
} from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import { createOrderConnectionProof } from '../createOrderEntry/connection';
import type { QuickEditScope } from '../quickEdit/types';

const unavailable = () => null;
const unguardedGeneration = () => 0;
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

/** Observe every committed identity transition, even when React batches a B→A round trip.
 * A null readiness gap or a reissued receipt for the same identity does not reset the visit. */
function createSelectionVisitTracker() {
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

/** Observe settled SDK identities at event time, including A→B→A before React commits.
 * A pending same-account session refresh does not reset an accepted denial visit. */
export function useOrderIdentityVisit() {
  const [tracker] = useState(() => {
    let previous: string | undefined;
    let serial = 0;
    return {
      getSnapshot() {
        const value = authClient.$store?.atoms?.session?.get?.();
        if (value && !value.isPending && !value.isRefetching && !value.error) {
          const next = JSON.stringify([
            value.data?.user?.id,
            value.data?.session?.id,
            value.data?.session?.userId,
          ]);
          if (next !== previous) {
            previous = next;
            serial++;
          }
        }
        return serial;
      },
      subscribe(notify: () => void) {
        return (
          authClient.$store?.atoms?.session?.listen?.(() => {
            this.getSnapshot();
            notify();
          }) ?? noSubscribe()
        );
      },
    };
  });
  // Bind once: the atom listener observes every published settled identity transition.
  const subscribe = useCallback((notify: () => void) => tracker.subscribe(notify), [tracker]);
  const serial = useSyncExternalStore(subscribe, tracker.getSnapshot, () => 0);
  return { serial, isCurrent: () => tracker.getSnapshot() === serial };
}

type DirectoryVisitIdentity = {
  client: ReturnType<typeof useApiClient>;
  identityEpoch: number;
  sessionVisit: number;
  selectionVisit: number;
  userId: string;
  sessionId: string;
  workspaceId: string;
  fingerprint: string;
};

function sameVisit(a: DirectoryVisitIdentity | null, b: DirectoryVisitIdentity | null) {
  return (
    a === b ||
    Boolean(
      a &&
      b &&
      a.client === b.client &&
      a.identityEpoch === b.identityEpoch &&
      a.sessionVisit === b.sessionVisit &&
      a.selectionVisit === b.selectionVisit &&
      a.userId === b.userId &&
      a.sessionId === b.sessionId &&
      a.workspaceId === b.workspaceId &&
      a.fingerprint === b.fingerprint
    )
  );
}

/** Orders remains read-only. A canonical member receipt authorizes the directory read,
 * never a write: no gate flags are used. All authority is rechecked at event/response time. */
export function useOrderDirectoryAdmission(additionalProof?: CapabilityConnectionProof) {
  // The direct detail route additionally retires on actual foreground and synchronous Back.
  const additionalGeneration = useSyncExternalStore(
    additionalProof?.subscribe ?? noSubscribe,
    additionalProof?.getSnapshot ?? unguardedGeneration,
    unavailable
  );
  const root = useRootSessionDispatch();
  const proof = root?.proof;
  const authority = proof?.authority;
  const session = authClient.useSession();
  const sdkVisit = useOrderIdentityVisit();
  const client = useApiClient();
  const { selectedWorkspace, isSelectionReady, selectionProof } = useWorkspaceContext();
  const [selectionVisits] = useState(createSelectionVisitTracker);
  const readSelection = useCallback(() => {
    const current = selectionProof?.getSnapshot() ?? null;
    selectionVisits.observe(current);
    return current;
  }, [selectionProof, selectionVisits]);
  const listenSelection = useCallback(
    (notify: () => void) =>
      selectionProof?.subscribe(() => {
        readSelection();
        notify();
      }) ?? noSubscribe(),
    [selectionProof, readSelection]
  );
  const selection = useSyncExternalStore(listenSelection, readSelection, unavailable);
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
        const stopAdditional = additionalProof?.subscribe(notify);
        return () => {
          stopFocus();
          stopNetwork?.();
          stopAdditional?.();
        };
      },
      getSnapshot() {
        return root?.isCurrent(proof) &&
          focus !== null &&
          focusSource.getSnapshot() === focus &&
          connectionGeneration !== null &&
          physical?.getSnapshot() === connectionGeneration &&
          additionalGeneration !== null &&
          (!additionalProof || additionalProof.getSnapshot() === additionalGeneration)
          ? connectionGeneration
          : null;
      },
    }),
    [
      root,
      proof,
      focusSource,
      focus,
      physical,
      connectionGeneration,
      additionalProof,
      additionalGeneration,
    ]
  );
  const baseCurrent = () =>
    rootCurrent &&
    sdkVisit.isCurrent() &&
    root?.isCurrent(proof) === true &&
    selectionProof?.getSnapshot() === selection &&
    connection.getSnapshot() !== null;

  const mountId = useId();
  // A genuinely committed different workspace/account/client/grant set starts a new visit,
  // even when returning to a previous one. A focus/network/root/selection gap is not a new visit.
  const candidate: DirectoryVisitIdentity | null =
    rootCurrent && proof && userId && sessionId && workspaceId && fingerprint !== undefined
      ? {
          client,
          identityEpoch: proof.identityEpoch,
          sessionVisit: sdkVisit.serial,
          selectionVisit: selectionVisits.serial(),
          userId,
          sessionId,
          workspaceId,
          fingerprint,
        }
      : null;
  const [storedVisit, setStoredVisit] = useState<{
    identity: DirectoryVisitIdentity | null;
    serial: number;
  }>({ identity: null, serial: 0 });
  const identityRetired = Boolean(
    storedVisit.identity &&
    ((proof?.authority.kind === 'signed-in' &&
      proof.identityEpoch !== storedVisit.identity.identityEpoch) ||
      proof?.authority.kind === 'signed-out' ||
      (root?.isCurrent(proof) && isSelectionReady && !workspaceId))
  );
  const changed = candidate ? !sameVisit(candidate, storedVisit.identity) : identityRetired;
  const visit = changed ? { identity: candidate, serial: storedVisit.serial + 1 } : storedVisit;
  if (changed) setStoredVisit(visit);
  const visitId = mountId + ':' + visit.serial;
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
    memberMatches && baseCurrent() && access.isCurrent(member)
      ? JSON.stringify([
          proof?.epoch,
          selection?.generation,
          focus,
          connectionGeneration,
          additionalGeneration,
          member.memberId,
          memberProofId(member),
        ])
      : null;
  // Only an authoritative member may establish a private visit. Retain that identity through
  // temporary authority loss, but never expose its content until a new exact opening is admitted.
  const [accepted, setAccepted] = useState<{
    visitId: string;
    memberId: string;
    scope: QuickEditScope;
  } | null>(null);
  const next =
    opening && visit.identity && member && permissions
      ? {
          visitId,
          memberId: member.memberId,
          scope: {
            userId: visit.identity.userId,
            workspaceId: visit.identity.workspaceId,
            permissions,
          },
        }
      : null;
  if (next && (accepted?.visitId !== next.visitId || accepted.memberId !== next.memberId))
    setAccepted(next);
  else if (!next && accepted && accepted.visitId !== visitId) setAccepted(null);
  const confirmed = next ?? (accepted?.visitId === visitId ? accepted : null);
  return {
    opening,
    scope: confirmed?.scope ?? null,
    memberId: confirmed?.memberId ?? null,
    scopeKey: confirmed ? JSON.stringify([confirmed.visitId, confirmed.memberId]) : null,
    ready: rootCurrent,
    connectionUnavailable:
      rootCurrent &&
      focus !== null &&
      (connectionGeneration === null || additionalGeneration === null),
    error: access.error,
    retry() {
      if (baseCurrent()) void access.refresh();
    },
    isCurrent: () => opening !== null && baseCurrent() && access.isCurrent(member),
    // The direct owner can retain a genuine late refusal through a temporary same-actor gap,
    // never a different committed selection visit.
    isSameVisit: () => {
      readSelection();
      if (
        !visit.identity ||
        !sdkVisit.isCurrent() ||
        sdkVisit.serial !== visit.identity.sessionVisit ||
        selectionVisits.serial() !== visit.identity.selectionVisit
      )
        return false;
      const live = authClient.$store?.atoms?.session?.get?.();
      // A genuine settled replacement or logout is not the same visit; a same-actor unsettled
      // refresh preserves its refusal. The root still separately gates every actual dispatch.
      if (live && !live.isPending && !live.isRefetching && !live.error) {
        return (
          live.data?.user?.id === visit.identity.userId &&
          live.data?.session?.id === visit.identity.sessionId &&
          live.data?.session?.userId === visit.identity.userId
        );
      }
      return true;
    },
    subscribe: (notify: () => void) => {
      const stopConnection = connection.subscribe(notify);
      const stopSelection = selectionProof?.subscribe(notify);
      const stopRoot = authClient.$store?.atoms?.session?.listen?.(notify);
      return () => {
        stopConnection();
        stopSelection?.();
        stopRoot?.();
      };
    },
  };
}
