import { onlineManager } from '@tanstack/react-query';

import type { WorkspaceSelectionProof, WorkspaceSelectionReceipt } from '@/shell/selectionProof';

import { createInboxAppVisibilityProof } from './appVisibility';
import { createInboxLifecyclePort, type InboxLifecycleProof } from './port';
import type { InboxSelectionExpectation } from './types';

/** Require a real browser connectivity snapshot as well as the query client's online state. */
export function createInboxNetworkProof(): InboxLifecycleProof {
  return {
    read: () =>
      typeof navigator !== 'undefined' && navigator.onLine === true && onlineManager.isOnline(),
    subscribe(listener) {
      const stop = onlineManager.subscribe(() => listener());
      // Initially offline can become online before the query manager observes any change.
      // Subscribe to the real browser event as well to notify even when its cached flag was already true.
      if (typeof window === 'undefined' || !window.addEventListener) return stop;
      window.addEventListener('online', listener);
      window.addEventListener('offline', listener);
      return () => {
        stop();
        window.removeEventListener('online', listener);
        window.removeEventListener('offline', listener);
      };
    },
  };
}

/** A settable route focus proof, seeded with the committed value so the first read is never a guess. */
export function createInboxFocusProof(initial: boolean): InboxLifecycleProof & {
  set: (next: boolean) => void;
} {
  const listeners = new Set<() => void>();
  let focused = initial;
  return {
    read: () => focused,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    // Notifies subscribers only on an actual change of focus.
    set(next) {
      if (next === focused) return;
      focused = next;
      listeners.forEach((listener) => listener());
    },
  };
}

/** Only a current authoritative selection can authorize private lifecycle reads. */
export function matchesInboxSelection(
  receipt: WorkspaceSelectionReceipt | null,
  expected: InboxSelectionExpectation
): boolean {
  return Boolean(
    receipt?.authority &&
    receipt.workspaceId === expected.workspaceId &&
    receipt.permissionFingerprint === expected.permissionFingerprint &&
    receipt.authority.userId === expected.userId &&
    receipt.authority.sessionId === expected.sessionId &&
    receipt.authority.client === expected.client &&
    receipt.generation === expected.generation
  );
}

export function createInboxSelectionProof(
  selection: WorkspaceSelectionProof | undefined,
  expected: InboxSelectionExpectation
): InboxLifecycleProof {
  if (!selection) return { read: () => false, subscribe: () => () => undefined };
  return {
    read: () => matchesInboxSelection(selection.getSnapshot(), expected),
    subscribe: (listener) => selection.subscribe(listener),
  };
}

/** Composes the browser network, document visibility and the route plus selection proofs into one lifecycle port. */
export function createInboxHostPort({
  focus,
  selection,
}: {
  focus: InboxLifecycleProof;
  selection: InboxLifecycleProof;
}) {
  const network = createInboxNetworkProof();
  return createInboxLifecyclePort({
    network: {
      read: () => network.read() === true && selection.read() === true,
      subscribe(listener) {
        const removers = [network.subscribe(listener), selection.subscribe(listener)];
        return () => removers.forEach((remove) => remove());
      },
    },
    appVisible: createInboxAppVisibilityProof(),
    routeFocused: {
      read: () => focus.read() === true && selection.read() === true,
      subscribe: (listener) => focus.subscribe(listener),
    },
  });
}
