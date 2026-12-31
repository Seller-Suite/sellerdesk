/** A currently committed selection, not a persisted preference or authorization to write.
 * Generations are never reused within this controller, even on A→B→A. */
export type WorkspaceSelectionAuthority = Readonly<{
  userId: string;
  sessionId: string;
  client: object;
}>;

export type WorkspaceSelectionReceipt = Readonly<{
  workspaceId: string;
  permissionFingerprint: string;
  generation: number;
  /** null is a standalone/legacy selection, never authoritative for private opt-in proof. */
  authority: WorkspaceSelectionAuthority | null;
}>;

export type WorkspaceSelectionProof = {
  getSnapshot: () => WorkspaceSelectionReceipt | null;
  subscribe: (notify: () => void) => () => void;
};

/** Owned by one WorkspaceProvider. An actual selection event retires the prior proof
 * synchronously, before the selection state or React context can render again. */
export function createWorkspaceSelectionProof() {
  let generation = 0;
  let snapshot: WorkspaceSelectionReceipt | null = null;
  const listeners = new Set<() => void>();
  function publish(next: WorkspaceSelectionReceipt | null) {
    snapshot = next;
    for (const listener of listeners) listener();
  }
  const proof: WorkspaceSelectionProof = {
    getSnapshot: () => snapshot,
    subscribe: (notify) => {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
  };
  return {
    proof,
    retire: () => {
      generation++;
      if (snapshot !== null) publish(null);
    },
    commit: (
      workspaceId: string,
      permissionFingerprint: string,
      authority: WorkspaceSelectionAuthority | null = null
    ) => {
      publish({ workspaceId, permissionFingerprint, generation: ++generation, authority });
    },
  };
}
