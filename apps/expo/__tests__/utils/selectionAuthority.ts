import type { WorkspaceSelectionProof, WorkspaceSelectionReceipt } from '@/shell/selectionProof';

type MirroredScope = {
  workspaceId?: string | undefined;
  permissions: readonly string[];
  userId?: string | undefined;
  sessionId?: string | undefined;
  client?: object | undefined;
};

/**
 * A synthetic provider selection proof that mirrors the mocked workspace, session and client. It publishes a
 * new, never-reused generation whenever any of them changes, as the real provider does, and carries the
 * actor authority the capability hook requires once a connection proof is supplied.
 */
export function createMirroredSelection(read: () => MirroredScope) {
  let generation = 0;
  let lastKey = '';
  let receipt: WorkspaceSelectionReceipt | null = null;
  const clients = new WeakMap<object, number>();
  let nextClientId = 0;
  const listeners = new Set<() => void>();
  // Give each distinct client object a stable numeric identity for the receipt key.
  function identify(client: object) {
    if (!clients.has(client)) clients.set(client, ++nextClientId);
    return clients.get(client);
  }
  const proof: WorkspaceSelectionProof = {
    // Publish a fresh receipt only when the mirrored workspace, actor or client changed.
    getSnapshot() {
      const scope = read();
      if (!scope.workspaceId || !scope.userId || !scope.sessionId || !scope.client) return null;
      const fingerprint = [...scope.permissions].sort().join(',');
      const key = JSON.stringify([
        scope.workspaceId,
        fingerprint,
        scope.userId,
        scope.sessionId,
        identify(scope.client),
      ]);
      if (key !== lastKey || !receipt) {
        lastKey = key;
        receipt = {
          workspaceId: scope.workspaceId,
          permissionFingerprint: fingerprint,
          generation: ++generation,
          authority: { userId: scope.userId, sessionId: scope.sessionId, client: scope.client },
        };
      }
      return receipt;
    },
    // Register a listener for receipt changes and return its unsubscribe.
    subscribe(notify) {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
  };
  return { proof, notify: () => [...listeners].forEach((listener) => listener()) };
}

/** A Better Auth session atom stand-in that always reads the current mocked session. */
export function createMirroredSessionAtom(read: () => unknown) {
  const listeners = new Set<() => void>();
  return {
    atom: {
      get: read,
      listen: (listener: () => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    notify: () => [...listeners].forEach((listener) => listener()),
  };
}
