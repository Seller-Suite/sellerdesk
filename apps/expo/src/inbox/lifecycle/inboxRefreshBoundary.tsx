import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type PropsWithChildren,
} from 'react';

import type { InboxVisit } from '../received/types';

import { createInboxRefreshCoordinator } from './coordinator';
import type { InboxLifecyclePort, InboxRefreshTarget } from './types';

const RefreshContext = createContext<ReturnType<typeof createInboxRefreshCoordinator> | null>(null);
const alwaysActive = () => true;
const noSubscription = () => () => undefined;

/** Opt-in boundary: only the web Inbox route mounts it (through InboxLifecycleHost); native stays unmounted until its proofs are proven. */
export function InboxRefreshBoundary({
  port,
  visit,
  children,
}: PropsWithChildren<{ port: InboxLifecyclePort; visit: InboxVisit }>) {
  const coordinator = useMemo(
    () => createInboxRefreshCoordinator(port, visit.isOpen),
    [port, visit]
  );
  useLayoutEffect(() => {
    const unsubscribe = visit.subscribe(coordinator.sync);
    coordinator.start();
    return () => {
      unsubscribe();
      coordinator.stop();
    };
  }, [coordinator, visit]);
  return <RefreshContext.Provider value={coordinator}>{children}</RefreshContext.Provider>;
}

/** Returns the staged coordinator, or null for the currently mounted, unchanged Inbox route. */
export function useInboxRefreshCoordinator() {
  return useContext(RefreshContext);
}

/** The provider owns the visibility proof; absent a provider, existing reader behaviour is unchanged. */
export function useInboxRefreshActive() {
  const coordinator = useInboxRefreshCoordinator();
  return useSyncExternalStore(
    coordinator?.subscribe ?? noSubscription,
    coordinator?.isActive ?? alwaysActive,
    coordinator ? () => false : alwaysActive
  );
}

/** Exposes the current authoritative online proof, distinct from background visibility. */
export function useInboxRefreshOnline() {
  const coordinator = useInboxRefreshCoordinator();
  return useSyncExternalStore(
    coordinator?.subscribe ?? noSubscription,
    coordinator?.isOnline ?? alwaysActive,
    coordinator ? () => false : alwaysActive
  );
}

/** Register one exact target for the lifetime of its current reader generation. */
export function useInboxRefreshTarget(identity: object, target: InboxRefreshTarget) {
  const coordinator = useInboxRefreshCoordinator();
  const current = useRef(target);
  useLayoutEffect(() => {
    current.current = target;
  });
  useLayoutEffect(() => {
    const registered = {
      refresh: (requestedAt: number | null) => current.current.refresh(requestedAt),
      cancel: () => target.cancel(),
    };
    return coordinator?.register(registered);
    // Only an exact reader identity change retires the registration; render changes update its callbacks above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coordinator, identity]);
}
