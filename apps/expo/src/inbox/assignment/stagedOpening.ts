import { onlineManager } from '@tanstack/react-query';
import { Platform } from 'react-native';

import type { CapabilityConnectionProof } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

/** The future Inbox owner must publish the selected conversation/opening synchronously. */
export type AssignmentOpening = Readonly<{
  workspaceId: string;
  conversationId: string;
  generation: number;
}>;

export type AssignmentOpeningProof = Readonly<{
  getSnapshot: () => AssignmentOpening | null;
  subscribe: (notify: () => void) => () => void;
}>;

/** The controller belongs to one canonical Inbox owner; every open is a new object, including A → B → A. */
export function createAssignmentOpeningProof() {
  let current: AssignmentOpening | null = null;
  let generation = 0;
  const listeners = new Set<() => void>();
  function publish(next: AssignmentOpening | null) {
    current = next;
    listeners.forEach((listener) => listener());
  }
  return {
    proof: {
      getSnapshot: () => current,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    } satisfies AssignmentOpeningProof,
    open: (workspaceId: string, conversationId: string) =>
      publish(Object.freeze({ workspaceId, conversationId, generation: ++generation })),
    retire: () => {
      generation++;
      publish(null);
    },
  };
}

/** Browser connectivity only. Native connectivity is not proven for this staged assignment host. */
export function createAssignmentWebConnectionProof(): CapabilityConnectionProof {
  let epoch = 0;
  const listeners = new Set<() => void>();
  function online() {
    return (
      Platform.OS === 'web' &&
      typeof navigator !== 'undefined' &&
      typeof window !== 'undefined' &&
      navigator.onLine === true &&
      onlineManager.isOnline()
    );
  }
  let prior = online();
  let snapshot: number | null = prior ? ++epoch : null;
  function update(force: boolean) {
    const next = online();
    if (force || next !== prior) {
      epoch++;
      prior = next;
      snapshot = next ? epoch : null;
    }
  }
  function handleEvent() {
    // Any observed connectivity event retires the old generation, including same-tick ABA.
    update(true);
    listeners.forEach((listener) => listener());
  }
  let release: (() => void) | undefined;
  return {
    getSnapshot: () => {
      update(false);
      return snapshot;
    },
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1 && Platform.OS === 'web' && typeof window !== 'undefined') {
        const unsubscribe = onlineManager.subscribe(handleEvent);
        window.addEventListener('online', handleEvent);
        window.addEventListener('offline', handleEvent);
        release = () => {
          unsubscribe();
          window.removeEventListener('online', handleEvent);
          window.removeEventListener('offline', handleEvent);
        };
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          release?.();
          release = undefined;
          update(true);
        }
      };
    },
  };
}
