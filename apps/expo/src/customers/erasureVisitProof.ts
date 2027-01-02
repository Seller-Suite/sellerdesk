import { useCallback, useLayoutEffect, useMemo, useSyncExternalStore } from 'react';

import { asRootSessionAtom, readRootSessionProof } from '@/auth/rootSessionAuthority';
import { authClient } from '@/lib/authClient';
import type { WorkspaceSelectionProof } from '@/shell/selectionProof';

const unavailable = () => 0;

function createErasureVisitTracker(
  client: object,
  selection: WorkspaceSelectionProof | undefined,
  atom: ReturnType<typeof asRootSessionAtom>
) {
  let mounted = false;
  let epoch = 0;
  let identity: string | undefined;
  let selected: string | undefined;
  let selectedClient: object | undefined;
  const listeners = new Set<() => void>();
  const snapshot = () => {
    const authority = readRootSessionProof(atom?.get()).authority;
    if (authority.kind === 'signed-in' || authority.kind === 'signed-out') {
      const next =
        authority.kind === 'signed-in'
          ? JSON.stringify([authority.userId, authority.sessionId])
          : 'signed-out';
      if (next !== identity) {
        identity = next;
        epoch++;
      }
    }
    const receipt = selection?.getSnapshot();
    if (receipt?.authority) {
      const next = JSON.stringify([
        receipt.workspaceId,
        receipt.permissionFingerprint,
        receipt.authority.userId,
        receipt.authority.sessionId,
      ]);
      if (next !== selected || receipt.authority.client !== selectedClient) {
        selected = next;
        selectedClient = receipt.authority.client;
        epoch++;
      }
    }
    return epoch;
  };
  return {
    getSnapshot: snapshot,
    subscribe(notify: () => void) {
      listeners.add(notify);
      const observe = () => {
        snapshot();
        notify();
      };
      const stopSession = atom?.listen(observe);
      const stopSelection = selection?.subscribe(observe);
      return () => {
        listeners.delete(notify);
        stopSession?.();
        stopSelection?.();
      };
    },
    activate() {
      mounted = true;
      listeners.forEach((listener) => listener());
    },
    retire() {
      mounted = false;
      epoch++;
    },
    isCurrent: (captured: number) =>
      mounted && client === selectedClient && snapshot() === captured,
  };
}

/** A late real denial may reach its original directory actor through a readiness gap, never a
 * settled account/workspace/grant ABA before React renders. No request is admitted by this latch. */
export function useCustomerErasureVisitProof(client: object, selection?: WorkspaceSelectionProof) {
  const atom = asRootSessionAtom(authClient.$store?.atoms?.session);
  const tracker = useMemo(
    () => createErasureVisitTracker(client, selection, atom),
    [atom, client, selection]
  );
  const epoch = useSyncExternalStore(tracker.subscribe, tracker.getSnapshot, unavailable);
  useLayoutEffect(() => {
    tracker.activate();
    return () => tracker.retire();
  }, [tracker]);
  return useCallback(() => tracker.isCurrent(epoch), [tracker, epoch]);
}
