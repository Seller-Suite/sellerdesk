import { useMemo, useSyncExternalStore } from 'react';

import type { WorkspaceSelectionProof, WorkspaceSelectionReceipt } from '@/shell/selectionProof';

const absent = () => 0;
const noop = () => () => undefined;

function sameSemanticSelection(a: WorkspaceSelectionReceipt | null, b: WorkspaceSelectionReceipt) {
  return (
    a?.workspaceId === b.workspaceId &&
    a.permissionFingerprint === b.permissionFingerprint &&
    a.authority?.client === b.authority?.client &&
    a.authority?.userId === b.authority?.userId &&
    a.authority?.sessionId === b.authority?.sessionId
  );
}

/** Keep a same-auth refusal through temporary selection retirement, but not a different
 * committed identity, including a batched A→B→A. Never retain a private row or credential. */
export function createCatalogSelectionVisit(proof: WorkspaceSelectionProof | undefined) {
  let prior: WorkspaceSelectionReceipt | null = null;
  let generation = 0;
  function observe() {
    const next = proof?.getSnapshot();
    if (next?.authority && !sameSemanticSelection(prior, next)) {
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
        }) ?? noop()
      );
    },
  };
}
export function useCatalogSelectionVisit(proof: WorkspaceSelectionProof | undefined) {
  const source = useMemo(() => createCatalogSelectionVisit(proof), [proof]);
  return useSyncExternalStore(source.subscribe, source.getSnapshot, absent);
}
const openingIds = new WeakMap<object, number>();
let nextOpeningId = 0;
export function catalogOpeningId(opening: object) {
  const previous = openingIds.get(opening);
  if (previous !== undefined) return previous;
  const value = ++nextOpeningId;
  openingIds.set(opening, value);
  return value;
}
