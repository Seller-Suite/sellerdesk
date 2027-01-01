import {
  ApiError,
  createActorBoundReceiptHealthClient,
  readActorBoundReceiptHealth,
  type ActorBoundReceiptHealthClient,
  type ReceiptHealthReadAttempt,
} from '@repo/api-client';
import type { ReceiptHealth, WorkspaceWriteCapabilities } from '@repo/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Platform } from 'react-native';

import { isPrivateReadRefusal, type PrivateReadVisit } from '@/providers/usePrivateReadVisit';
import type { CapabilityConnectionProof } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';
import { resolveApiUrl } from '@/lib/apiUrl';
import { authClient } from '@/lib/authClient';
import { captureRegisteredSessionRecheck } from '@/lib/sessionRecheck';

import type { OverviewReadState } from '../types';

export type OverviewOpening = {
  workspaceId: string;
  userId: string;
  sessionId: string;
  connection: CapabilityConnectionProof;
  generation: number;
  isCurrent: () => boolean;
};

type Options = {
  enabled: boolean;
  scopeKey: string;
  opening: OverviewOpening | null;
  capability: WorkspaceWriteCapabilities | null;
  isCapabilityCurrent: (capability: WorkspaceWriteCapabilities | null) => boolean;
  visit: PrivateReadVisit;
};
let nextAttemptId = 0;

function combineSignals(first: AbortSignal, second: AbortSignal) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  first.addEventListener('abort', abort, { once: true });
  second.addEventListener('abort', abort, { once: true });
  if (first.aborted || second.aborted) abort();
  return {
    signal: controller.signal,
    dispose: () => {
      first.removeEventListener('abort', abort);
      second.removeEventListener('abort', abort);
    },
  };
}

/** Actual actor-bound reader only. No ordinary GET fallback, default disabled until
 * the existing actor-bearing server route is mounted in a separately verified pair. */
export function useGuardedOverviewReadiness({
  enabled,
  scopeKey,
  opening,
  capability,
  isCapabilityCurrent,
  visit,
}: Options): OverviewReadState<ReceiptHealth> {
  const cache = useQueryClient();
  const mount = useId();
  const [observerCache] = useState(() => cache);
  const [retiredEpoch, notifyRetired] = useReducer((epoch: number) => epoch + 1, 0);
  const transport = useMemo<ActorBoundReceiptHealthClient | null>(() => {
    if (!enabled || !opening) return null;
    return createActorBoundReceiptHealthClient(
      resolveApiUrl(process.env.EXPO_PUBLIC_API_URL, __DEV__),
      {
        auth: {
          usesBrowserCookies: Platform.OS === 'web',
          getCookie: () => authClient.getCookie(),
          captureRequestCurrent: () => opening.isCurrent,
          captureUnauthorized: () =>
            opening.isCurrent() ? captureRegisteredSessionRecheck() : undefined,
        },
      }
    );
  }, [enabled, opening]);
  const registration = useMemo(() => {
    if (!transport || !opening || !capability || !enabled || cache !== observerCache) return null;
    const { userId, sessionId, workspaceId } = opening;
    const attempt: ReceiptHealthReadAttempt = Object.freeze({
      client: transport,
      userId,
      sessionId,
      workspaceId,
      memberId: capability.memberId,
    });
    return { id: ++nextAttemptId, opening, capability, attempt };
    // Each synchronously retired registration requires a fresh attempt, even if a read returns
    // the same object before React observes its temporary pending state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transport, opening, capability, enabled, cache, observerCache, retiredEpoch]);
  type Registration = { opening: NonNullable<typeof registration>; controller: AbortController };
  const live = useRef<Registration | null>(null);
  // A disabled observer still creates a cache entry. Do not retain private scope metadata
  // when the actual opening is unavailable, including transient root refresh or offline.
  const key = registration
    ? (['workspace-overview', scopeKey, mount, 'readiness', registration.id] as const)
    : (['inactive-query', 'overview-readiness'] as const);
  function isCurrent(value: Registration | null) {
    return Boolean(
      value &&
      live.current === value &&
      value.opening === registration &&
      !value.controller.signal.aborted &&
      value.opening.opening.isCurrent() &&
      visit.isCurrent() &&
      isCapabilityCurrent(value.opening.capability)
    );
  }
  useLayoutEffect(() => {
    if (!registration) return;
    const current: Registration = { opening: registration, controller: new AbortController() };
    live.current = current;
    const check = () => {
      if (live.current !== current || current.controller.signal.aborted) return;
      if (!isCurrent(current)) {
        current.controller.abort();
        queueMicrotask(() => {
          if (live.current === current) notifyRetired();
        });
      }
    };
    const stopConnection = registration.opening.connection.subscribe(check);
    const stopCache = cache.getQueryCache().subscribe(check);
    const atom = authClient.$store?.atoms?.session;
    const stopSession = atom?.listen?.(check);
    if (!isCurrent(current)) current.controller.abort();
    return () => {
      current.controller.abort();
      if (live.current === current) live.current = null;
      stopConnection();
      stopCache();
      stopSession?.();
      cache.removeQueries({ queryKey: key, exact: true });
    };
    // Exact immutable registration owns subscriptions and captured read authority.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [registration, cache]);

  const query = useQuery(
    {
      queryKey: key,
      enabled: Boolean(registration && !visit.refused),
      retry: false,
      retryOnMount: false,
      networkMode: 'always',
      structuralSharing: false,
      staleTime: 0,
      gcTime: 0,
      queryFn: async ({ signal }) => {
        const current = live.current;
        if (!registration || !transport || !current || !isCurrent(current))
          throw new Error('Readiness unavailable.');
        const combined = combineSignals(signal, current.controller.signal);
        try {
          const result = await readActorBoundReceiptHealth(
            transport,
            registration.attempt,
            (attempt) => attempt === registration.attempt && isCurrent(current),
            { signal: combined.signal }
          );
          if (combined.signal.aborted || !isCurrent(current)) {
            throw new Error('Readiness retired.');
          }
          if (
            result.memberId !== registration.capability.memberId ||
            result.health.workspaceId !== registration.opening.workspaceId
          ) {
            visit.refuse();
            throw new Error('Readiness actor changed.');
          }
          return result.health;
        } catch (error) {
          // The SDK preserves only the true status for a retired response. A refusal still
          // retires the originating authenticated visit, never a replacement visit.
          if (
            isPrivateReadRefusal(error) ||
            (isCurrent(current) &&
              error instanceof ApiError &&
              error.code === 'response_actor_mismatch')
          )
            visit.refuse();
          throw error;
        } finally {
          combined.dispose();
        }
      },
    },
    observerCache
  );

  if (!enabled) return { kind: 'unavailable' };
  const current = live.current;
  // Fail closed against the live controller even between subscribed state snapshots.
  // The retirement notification drives the render, while this synchronous guard prevents stale data.
  // eslint-disable-next-line react-hooks/refs
  if (!registration || !isCurrent(current)) return { kind: 'loading' };
  if (query.status === 'success' && query.fetchStatus === 'idle' && query.data) {
    return { kind: 'data', data: query.data };
  }
  if (query.status === 'error' && query.fetchStatus === 'idle') {
    return {
      kind: 'error',
      retry: () => {
        if (!isCurrent(current)) return;
        const state = cache.getQueryState(key);
        if (state?.status !== 'error' || state.fetchStatus !== 'idle') return;
        if (query.error instanceof ApiError && isPrivateReadRefusal(query.error)) return;
        void query.refetch();
      },
    };
  }
  return { kind: 'loading' };
}
