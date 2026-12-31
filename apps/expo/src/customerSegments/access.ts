import type { QueryClient } from '@tanstack/react-query';
import { onlineManager } from '@tanstack/react-query';
import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import type { CustomerSegmentScope } from './types';

/** The host supplies explicit authoritative connectivity, never the native default-true query manager. */
export type SegmentOnlineProof = {
  read: () => boolean;
  subscribe: (listener: () => void) => () => void;
};

/** One authenticated scope's sticky refusal and original member binding, shared across current and retired mounts. */
export function createSegmentLatch() {
  const listeners = new Set<() => void>();
  let refused = false;
  let notified = false;
  let memberId: string | undefined;
  return {
    isRefused: () => refused,
    // A re-bound membership is not the actor whose private data this scope previously accepted.
    bindMember(member: string) {
      if (memberId && memberId !== member) return false;
      memberId = member;
      return true;
    },
    // An actual late denial remains authoritative even if its originating query or component is retired.
    refuse() {
      if (refused) return;
      refused = true;
      listeners.forEach((listener) => listener());
    },
    // Deliver at most one authorization refresh to a CURRENT subscriber for this identity.
    notifyOnce(notify?: () => void) {
      if (!refused || notified || !notify) return;
      notified = true;
      notify();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
export type SegmentLatch = ReturnType<typeof createSegmentLatch>;

// Registry lifetime follows the real query cache and transport objects; no evicted denial can be silently reopened.
const MAX_SCOPE_LATCHES = 128;
const latches = new WeakMap<
  QueryClient,
  WeakMap<object, WeakMap<object, Map<string, SegmentLatch>>>
>();

/** Resolves one actual authenticated identity, independently of temporary readiness or mounted reader identity. */
export function segmentLatchFor(
  queryClient: QueryClient,
  actorTransport: object,
  segmentTransport: object,
  identity: string
): SegmentLatch {
  let actors = latches.get(queryClient);
  if (!actors) {
    actors = new WeakMap();
    latches.set(queryClient, actors);
  }
  let transports = actors.get(actorTransport);
  if (!transports) {
    transports = new WeakMap();
    actors.set(actorTransport, transports);
  }
  let scopes = transports.get(segmentTransport);
  if (!scopes) {
    scopes = new Map();
    transports.set(segmentTransport, scopes);
  }
  let latch = scopes.get(identity);
  if (!latch) {
    // Do not evict a sticky denial. A pathological number of identities fails closed instead.
    if (scopes.size >= MAX_SCOPE_LATCHES) {
      const overflow = scopes.get('overflow') ?? createSegmentLatch();
      overflow.refuse();
      scopes.set('overflow', overflow);
      return overflow;
    }
    latch = createSegmentLatch();
    scopes.set(identity, latch);
  }
  return latch;
}

/** Exposes the same denial synchronously to every current mount, but never refreshes an unrelated retired identity. */
export function useSegmentRefusal(latch: SegmentLatch, onAccessLost?: () => void) {
  const denied = useSyncExternalStore(latch.subscribe, latch.isRefused, latch.isRefused);
  useLayoutEffect(() => {
    if (denied) latch.notifyOnce(onAccessLost);
  }, [denied, latch, onAccessLost]);
  return denied;
}

let nextVisitId = 0;
/** Generates a unique opaque cache partition, not a reusable identity key containing private search or session data. */
export function nextSegmentVisitId() {
  return ++nextVisitId;
}

/** Creates a live registration for one exact mount/attempt, retired before a newer render's reads can be accepted. */
export function useSegmentReadVisit(
  latch: SegmentLatch,
  isAuthorizedNow: () => boolean,
  identity: object,
  onOpeningLost?: () => void
) {
  const instance = useMemo(() => ({ id: nextSegmentVisitId(), identity }), [identity]);
  const current = useRef<object | null>(null);
  const sharedRefused = useSegmentRefusal(latch);
  const [openingLatch] = useState(createSegmentLatch);
  const openingRefused = useSegmentRefusal(openingLatch);
  useLayoutEffect(() => {
    current.current = instance;
    return () => {
      current.current = null;
    };
  }, [instance]);
  return {
    id: instance.id,
    refused: sharedRefused || openingRefused,
    refuse: latch.refuse,
    refuseOpening: onOpeningLost
      ? () => {
          if (
            current.current !== instance ||
            latch.isRefused() ||
            openingLatch.isRefused() ||
            !isAuthorizedNow()
          ) {
            latch.refuse();
            return;
          }
          openingLatch.refuse();
          onOpeningLost();
        }
      : undefined,
    isCurrent: () =>
      current.current === instance &&
      !latch.isRefused() &&
      !openingLatch.isRefused() &&
      isAuthorizedNow(),
  };
}

/** An exact identity fingerprint for the refusal registry; it never becomes a query key or contains search text. */
export function segmentIdentity(
  scope: Pick<
    CustomerSegmentScope,
    'userId' | 'sessionId' | 'clientRevision' | 'workspaceId' | 'permissions'
  >
) {
  return JSON.stringify([
    scope.userId,
    scope.sessionId,
    scope.clientRevision,
    scope.workspaceId,
    [...scope.permissions].sort(),
  ]);
}

/** The direct online proof must agree with the query manager, including between an event and a later render. */
export function segmentOnlineNow(proof: SegmentOnlineProof | undefined) {
  return proof?.read() === true && onlineManager.isOnline();
}

/** A monotonic online stretch changes even when offline->online happens before React paints. */
export function createSegmentConnectivity(proof: SegmentOnlineProof | undefined) {
  let snapshot = { ready: segmentOnlineNow(proof), epoch: 0 };
  // Read current state synchronously, advancing identity only when the proof actually changes.
  function read() {
    const ready = segmentOnlineNow(proof);
    if (ready !== snapshot.ready) snapshot = { ready, epoch: snapshot.epoch + 1 };
    return snapshot;
  }
  const server = { ready: false, epoch: -1 };
  return {
    read,
    serverSnapshot: () => server,
    // A held action or read cannot survive an offline/online ABA even when React batches that transition.
    isCurrent(expected: typeof snapshot) {
      return expected.ready && read() === expected;
    },
    subscribe(listener: () => void) {
      const sync = () => {
        read();
        listener();
      };
      const unsubscribeProof = proof?.subscribe(sync);
      const unsubscribeManager = onlineManager.subscribe(sync);
      return () => {
        unsubscribeProof?.();
        unsubscribeManager();
      };
    },
  };
}
