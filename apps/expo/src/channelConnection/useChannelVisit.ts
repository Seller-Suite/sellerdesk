import { useApiClient } from '@repo/api-client';
import { useCallback, useId, useState, useSyncExternalStore } from 'react';

import { useRootSessionDispatch } from '@/auth/rootSessionDispatch';
import type { WorkspaceSelectionReceipt } from '@/shell/selectionProof';
import { useWorkspaceContext } from '@/shell/workspaceContext';

const unavailable = () => null;
const noSubscription = () => () => undefined;

/** The exact receipt stream records committed A→B→A, even before React can render B. A gap alone is not a new visit. */
function createSelectionVisit() {
  let prior: WorkspaceSelectionReceipt | null = null;
  let serial = 0;
  return {
    observe(next: WorkspaceSelectionReceipt | null) {
      if (!next?.authority) return;
      if (
        !prior ||
        prior.workspaceId !== next.workspaceId ||
        prior.permissionFingerprint !== next.permissionFingerprint ||
        prior.authority?.userId !== next.authority.userId ||
        prior.authority?.sessionId !== next.authority.sessionId ||
        prior.authority?.client !== next.authority.client
      )
        serial++;
      prior = next;
    },
    serial: () => serial,
  };
}

type Identity = {
  key: string;
  rootEpoch: number | undefined;
  selectionVisit: number;
  client: object;
};
function sameIdentity(a: Identity | null, b: Identity) {
  return (
    a?.key === b.key &&
    a.rootEpoch === b.rootEpoch &&
    a.selectionVisit === b.selectionVisit &&
    a.client === b.client
  );
}
function createRefusal() {
  let refused = false;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => refused,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refuse() {
      if (refused) return;
      refused = true;
      listeners.forEach((listener) => listener());
    },
  };
}
const notRefused = () => false;

/** A real late refusal belongs to its original visit, never a later account/workspace A→B→A.
 * Same-identity focus/network/readiness gaps retain the original latch. */
export function useChannelVisit(
  identityKey: string | null,
  userId: string | undefined,
  sessionId: string | undefined
) {
  const root = useRootSessionDispatch();
  const client = useApiClient();
  const { selectedWorkspace, selectionProof } = useWorkspaceContext();
  const [tracker] = useState(createSelectionVisit);
  const read = useCallback(() => {
    const receipt = selectionProof?.getSnapshot() ?? null;
    tracker.observe(receipt);
    return receipt;
  }, [selectionProof, tracker]);
  const subscribe = useCallback(
    (listener: () => void) =>
      selectionProof?.subscribe(() => {
        read();
        listener();
      }) ?? noSubscription(),
    [selectionProof, read]
  );
  const receipt = useSyncExternalStore(subscribe, read, unavailable);
  const auth = root?.proof?.authority;
  const candidate: Identity | null =
    identityKey &&
    receipt?.authority &&
    auth?.kind === 'signed-in' &&
    auth.userId === userId &&
    auth.sessionId === sessionId &&
    receipt.workspaceId === selectedWorkspace?.id &&
    receipt.permissionFingerprint === selectedWorkspace.permissions.slice().sort().join(',') &&
    receipt.authority.client === client &&
    receipt.authority.userId === auth.userId &&
    receipt.authority.sessionId === auth.sessionId
      ? {
          key: identityKey,
          rootEpoch: root?.proof?.identityEpoch,
          selectionVisit: tracker.serial(),
          client,
        }
      : null;
  const id = useId();
  const [stored, setStored] = useState(() => ({
    identity: candidate,
    serial: 0,
    latch: createRefusal(),
  }));
  const changed = candidate !== null && !sameIdentity(stored.identity, candidate);
  const visit = changed
    ? { identity: candidate, serial: stored.serial + 1, latch: createRefusal() }
    : stored;
  if (changed) setStored(visit);
  const accessRefused = useSyncExternalStore(
    visit.latch.subscribe,
    visit.latch.getSnapshot,
    notRefused
  );
  return {
    visitId: `${id}:${visit.serial}`,
    accessRefused: Boolean(identityKey && visit.identity?.key === identityKey && accessRefused),
    latchAccessRefusal: visit.latch.refuse,
    isRefused: visit.latch.getSnapshot,
  };
}
