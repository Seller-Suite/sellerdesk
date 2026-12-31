import { getCustomerErasureImpact, type ApiClient, type ApiError } from '@repo/api-client';
import { onlineManager, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';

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
export class RetiredVisitError extends Error {
  constructor() {
    super('This private read belongs to a retired visit.');
    this.name = 'RetiredVisitError';
  }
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
  const gate = useRef({ mounted: false, ready, generation: 0 });
  const queryKey = useMemo(
    () => erasureImpactQueryKey(workspaceId, scopeKey),
    [workspaceId, scopeKey]
  );
  const { isCurrent, refused } = visit;

  /** Whether this visit may still read or accept an answer, optionally in the generation that started it. */
  const isLive = (generation?: number) =>
    gate.current.mounted &&
    gate.current.ready &&
    isCurrent() &&
    (!actorProof || (actorProof.isCurrent() && onlineManager.isOnline())) &&
    (generation === undefined || gate.current.generation === generation);

  const query = useQuery({
    queryKey,
    enabled: ready && !refused && (!actorProof || actorProof.isCurrent()),
    ...(actorProof ? { networkMode: 'always' as const } : {}),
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
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  useLayoutEffect(() => {
    const state = gate.current;
    state.mounted = true;
    void removeErasureImpactOutsideVisit(queryClient, queryKey);
    return () => {
      state.mounted = false;
      state.generation += 1;
      void removeErasureImpactVisit(queryClient, queryKey);
    };
  }, [queryClient, queryKey]);

  useLayoutEffect(() => {
    gate.current.ready = ready;
    if (!ready) gate.current.generation += 1;
  }, [ready]);

  useLayoutEffect(() => {
    if (refused) {
      void removeErasureImpactAfterRefusal(queryClient, queryKey, refusal?.status ?? 401);
    } else if (!ready) {
      void removeErasureImpactVisit(queryClient, queryKey);
    }
  }, [refused, refusal, ready, queryClient, queryKey]);

  // A handler belongs to one readiness and refusal state of this visit; any change retires it.
  const registration = useRef<object | undefined>(undefined);
  const token = useMemo(() => ({}), [ready, refused]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    registration.current = token;
    return () => {
      registration.current = undefined;
    };
  }, [token]);

  /** Reads again, only from a handler of the current state of a live visit; a stale handler does nothing. */
  const refresh = useCallback(() => {
    if (registration.current !== token || !isLive()) return;
    void query.refetch();
  }, [token, query]); // eslint-disable-line react-hooks/exhaustive-deps

  const usable =
    ready && !refused && (!actorProof || (actorProof.isCurrent() && onlineManager.isOnline()));
  return {
    data: usable ? query.data : undefined,
    error: usable && !(query.error instanceof RetiredVisitError) ? query.error : null,
    isPending: query.isPending || query.error instanceof RetiredVisitError,
    isFetching: query.isFetching,
    refused,
    refusal,
    refresh,
  };
}
