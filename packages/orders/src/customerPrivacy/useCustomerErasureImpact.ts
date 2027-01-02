import { getCustomerErasureImpact, type ApiClient, type ApiError } from '@repo/api-client';
import { onlineManager, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import {
  erasureImpactQueryKey,
  removeErasureImpactAfterRefusal,
  removeErasureImpactOutsideVisit,
  removeErasureImpactVisit,
} from './queryKeys';
import {
  isPrivateReadRefusal,
  usePrivateReadVisit,
  type PrivateReadVisit,
} from './usePrivateReadVisit';

/** Thrown when a read starts or answers after its visit was retired; it is dropped, never shown or kept. */
const inactiveErasureKey = ['inactive-query', 'erasure-impact'] as const;

export class RetiredVisitError extends Error {
  constructor() {
    super('This private read belongs to a retired visit.');
    this.name = 'RetiredVisitError';
  }
}

/** One stable, monotonic attempt snapshot per review, including connection ABA and explicit refresh. */
function createErasureAttemptStore() {
  let snapshot = { online: onlineManager.isOnline(), epoch: 0 };
  const serverSnapshot = { online: false, epoch: 0 };
  const listeners = new Set<() => void>();
  const retirements = new Set<() => void>();
  let stop: (() => void) | undefined;

  /** Retire the previous key before React can observe a replacement read attempt. */
  const advance = (online: boolean) => {
    snapshot = { online, epoch: snapshot.epoch + 1 };
    // Retire the old query before React observes the new snapshot.
    for (const retire of [...retirements]) retire();
    for (const notify of [...listeners]) notify();
  };
  const update = () => {
    const online = onlineManager.isOnline();
    if (snapshot.online !== online) advance(online);
  };

  /** Shares one manager subscription across cache retirement and React consumers. */
  const subscribeTo = (subscribers: Set<() => void>, notify: () => void) => {
    subscribers.add(notify);
    if (!stop) stop = onlineManager.subscribe(update);
    update();
    return () => {
      subscribers.delete(notify);
      if (listeners.size === 0 && retirements.size === 0) {
        stop?.();
        stop = undefined;
      }
    };
  };

  return {
    getSnapshot: () => snapshot,
    getServerSnapshot: () => serverSnapshot,
    subscribe: (notify: () => void) => subscribeTo(listeners, notify),
    subscribeRetirement: (notify: () => void) => subscribeTo(retirements, notify),
    /** Refresh is a new key, never a background refetch that could retain the previous counts. */
    refresh() {
      if (snapshot.online && onlineManager.isOnline()) advance(true);
    },
  };
}

type Params = {
  client: ApiClient;
  workspaceId: string;
  customerId: string;
  /** The whole visit scope; the component that owns this hook is remounted whenever it changes. */
  scopeKey: string;
  /** The session, workspace selection and transport are settled. */
  ready: boolean;
  /** Called once if this visit is refused while it is still mounted; never after retirement. */
  onAccessLost?: (error: ApiError) => void;
  /** The host screen's own visit, shared with its other private reads; when absent the review keeps its own. */
  authorizationVisit?: PrivateReadVisit;
  actorProof?: import('./types').CustomerPrivacyTarget['actorProof'];
};

/**
 * Reads one customer's erasure impact counts for exactly one authenticated visit. A read starts, refreshes
 * and is accepted only while the visit is mounted, ready, unrefused and in the same generation. A refusal
 * (401, 403 or 404) latches until a fresh scope replaces the visit, hides and removes the counts at once,
 * and nothing is kept after the visit ends: no stale time, no cache time, no retry.
 */
export function useCustomerErasureImpact({
  client,
  workspaceId,
  customerId,
  scopeKey,
  ready,
  onAccessLost,
  authorizationVisit,
  actorProof,
}: Params) {
  const queryClient = useQueryClient();
  const refusalRef = useRef<ApiError | null>(null);
  const [refusal, setRefusal] = useState<ApiError | null>(null);
  const ownVisit = usePrivateReadVisit();
  // A refusal here refuses the host's visit too, and a refusal the host already took hides this review.
  const visit = authorizationVisit ?? ownVisit;
  const listener = useRef(onAccessLost);
  useLayoutEffect(() => {
    listener.current = onAccessLost;
  }, [onAccessLost]);
  const mount = useId();
  const [connectionStore] = useState(createErasureAttemptStore);
  const connection = useSyncExternalStore(
    connectionStore.subscribe,
    connectionStore.getSnapshot,
    connectionStore.getServerSnapshot
  );
  const gate = useRef({ mounted: false, ready, generation: 0 });
  const privateKey = useMemo(
    () => erasureImpactQueryKey(workspaceId, JSON.stringify([scopeKey, mount, connection.epoch])),
    [workspaceId, scopeKey, mount, connection.epoch]
  );
  const { isCurrent, refused } = visit;
  const active = ready && connection.online && !refused && (!actorProof || actorProof.isCurrent());
  const queryKey = actorProof && !active ? inactiveErasureKey : privateKey;

  /** Whether this visit may still read or accept an answer, optionally in the generation that started it. */
  const isLive = (generation?: number) =>
    gate.current.mounted &&
    gate.current.ready &&
    isCurrent() &&
    connection.online &&
    onlineManager.isOnline() &&
    connectionStore.getSnapshot() === connection &&
    (!actorProof || actorProof.isCurrent()) &&
    (generation === undefined || gate.current.generation === generation);

  const query = useQuery({
    queryKey,
    enabled: active,
    // Never pause and replay a previously requested private read on reconnect.
    networkMode: 'always',
    queryFn: async ({ signal }) => {
      if (!isLive()) throw new RetiredVisitError();
      const { generation } = gate.current;
      try {
        const result = await getCustomerErasureImpact(
          client,
          { workspaceId, customerId },
          actorProof
            ? { signal, expectedMemberId: actorProof.memberId, isCurrent: () => isLive(generation) }
            : { signal }
        );
        if (!isLive(generation)) throw new RetiredVisitError();
        return result;
      } catch (error) {
        if (isPrivateReadRefusal(error)) {
          // Only the first refusal of a visit that is still mounted and unrefused tells the host.
          const first = !refusalRef.current && gate.current.mounted && isCurrent();
          if (first) {
            refusalRef.current = error;
            setRefusal(error);
          }
          visit.refuse();
          if (first) listener.current?.(error);
        }
        throw error;
      }
    },
    gcTime: 0,
    staleTime: 0,
    retry: false,
    structuralSharing: false,
    placeholderData: undefined,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  useLayoutEffect(() => {
    const state = gate.current;
    state.mounted = true;
    if (queryKey === privateKey) void removeErasureImpactOutsideVisit(queryClient, privateKey);
    // Observe every online-manager transition and explicit refresh, including same-tick ABA.
    // An old handler and cache are retired synchronously before React commits the new attempt.
    const unsubscribe = connectionStore.subscribeRetirement(() => {
      state.generation += 1;
      void removeErasureImpactVisit(queryClient, privateKey);
    });
    const stopActor = actorProof?.subscribe(() => {
      if (!actorProof.isCurrent()) {
        state.generation++;
        void removeErasureImpactVisit(queryClient, privateKey);
      }
    });
    return () => {
      unsubscribe();
      stopActor?.();
      state.mounted = false;
      state.generation += 1;
      void removeErasureImpactVisit(queryClient, privateKey);
    };
  }, [connectionStore, queryClient, queryKey, privateKey, actorProof]);

  useLayoutEffect(() => {
    gate.current.ready = ready;
    if (!ready) gate.current.generation += 1;
  }, [ready]);

  useLayoutEffect(() => {
    if (refused) {
      void removeErasureImpactAfterRefusal(queryClient, privateKey, refusal?.status ?? 401);
    } else if (!ready) {
      void removeErasureImpactVisit(queryClient, privateKey);
    }
  }, [refused, refusal, ready, queryClient, privateKey]);

  // A handler belongs to one settled answer or error of this visit; any change retires it.
  const registration = useRef<object | undefined>(undefined);
  const token = useMemo(
    () => ({}),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ready, refused, connection, query.data, query.error, query.fetchStatus]
  );
  useLayoutEffect(() => {
    registration.current = token;
    return () => {
      registration.current = undefined;
    };
  }, [token]);

  /** Reads again, only from a handler of the current state of a live visit; a stale handler does nothing. */
  const refresh = useCallback(() => {
    if (registration.current !== token || !isLive()) return;
    const state = queryClient.getQueryState(queryKey);
    if (
      state?.fetchStatus !== 'idle' ||
      (state.status !== 'success' && state.status !== 'error') ||
      state.data !== query.data ||
      state.error !== query.error
    )
      return;
    // Move the key synchronously. The next query cannot dispatch until its new observer renders
    // with no earlier answer; TanStack's deferred refetch notifications cannot show old counts.
    connectionStore.refresh();
  }, [token, query]); // eslint-disable-line react-hooks/exhaustive-deps

  const usable =
    ready &&
    !refused &&
    connection.online &&
    onlineManager.isOnline() &&
    (!actorProof || actorProof.isCurrent());
  return {
    // A refresh is a new private check, not permission to display earlier counts during its answer.
    data: usable && query.fetchStatus === 'idle' ? query.data : undefined,
    online: connection.online && onlineManager.isOnline(),
    error: usable && !(query.error instanceof RetiredVisitError) ? query.error : null,
    isPending: query.isPending || query.isFetching || query.error instanceof RetiredVisitError,
    refused,
    refusal,
    refresh,
  };
}
