import { useSyncExternalStore, type PropsWithChildren } from 'react';

import { createRootSessionAuthority } from '@/auth/rootSessionAuthority';
import { RootSessionDispatchProvider } from '@/auth/rootSessionDispatch';

/** Synthetic SDK atom using the actual monotonic proof controller; no credentials or network. */
export function createRootSessionProofFixture(read: () => unknown) {
  const listeners = new Set<() => void>();
  const store = createRootSessionAuthority({
    get: read,
    listen(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });
  const isCurrent = (proof: ReturnType<typeof store.getSnapshot> | undefined) =>
    proof !== undefined && store.getSnapshot() === proof && proof.access !== undefined;
  function Wrapper({ children }: PropsWithChildren) {
    const snapshot = useSyncExternalStore(
      store.subscribe,
      store.getSnapshot,
      store.getServerSnapshot
    );
    return (
      <RootSessionDispatchProvider
        proof={snapshot.access ? snapshot : undefined}
        isCurrent={isCurrent}
      >
        {children}
      </RootSessionDispatchProvider>
    );
  }
  return { Wrapper, notify: () => listeners.forEach((listener) => listener()) };
}
