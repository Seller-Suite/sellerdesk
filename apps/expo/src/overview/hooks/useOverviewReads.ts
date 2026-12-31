import { getReceiptHealth, getWorkspaceWriteCapabilities, useApiClient } from '@repo/api-client';
import type { Permission, ReceiptHealth, WorkspaceWriteCapabilities } from '@repo/contracts';
import {
  onlineManager,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import { useId, useLayoutEffect, useState } from 'react';

import { isPrivateReadRefusal, type PrivateReadVisit } from '@/providers/usePrivateReadVisit';

import type { OverviewReadState } from '../types';
import {
  canReadReadiness,
  isSameWorkspaceId,
  overviewKey,
  overviewScopePrefix,
  samePermissions,
} from '../utils';
import { createRetryGate, type OverviewReadName } from './retryGate';
import { useOverviewOnline } from './useOverviewOnline';

type Options = {
  scopeKey: string;
  workspaceId: string;
  permissions: readonly Permission[];
  /** Whether the session and the workspace selection have settled; nothing is read before. */
  ready: boolean;
  visit: PrivateReadVisit;
};

/** Turns one query into what a panel may show: data only when the read is settled, successful, not refetching and online. */
function resolveReadState<Data>(
  query: UseQueryResult<Data>,
  live: boolean,
  online: boolean,
  retry: () => void
): OverviewReadState<Data> {
  if (!live) return { kind: online ? 'loading' : 'offline' };
  if (query.status === 'error') return { kind: 'error', retry };
  if (query.status === 'success' && query.fetchStatus === 'idle' && query.data !== undefined) {
    return { kind: 'data', data: query.data };
  }
  return { kind: 'loading' };
}

/**
 * Reads what the Overview shows for one authorization visit: the write capabilities of the business and, only for
 * a member who may manage channels, its setup readiness. Both are plain GETs without retries or caching; they
 * live only while this view is mounted, the session is ready, the device is online and the visit is not refused.
 *
 * Nothing is shown unless the read is settled, successful and online: a pending, refetching, paused, failed or
 * offline read yields no data even if the cache still holds an earlier answer, and leaving the live state purges
 * the cache for this visit. A refusal, even one that arrives late from a retired attempt of this same visit, closes
 * the visit. An answer that names another business or other permissions than the ones this app selected is
 * suppressed in the same render it arrives (`accessChanged`) and closes the visit before paint. A retry is a
 * guarded callback: at the moment it is pressed it consults the live online state and this visit's exact cached
 * query (still present, failed and idle, so a paused fetch can never be queued to replay later), and does nothing
 * unless this view is mounted and the actor, business, client, visit and the read itself are exactly the current ones.
 */
export function useOverviewReads({ scopeKey, workspaceId, permissions, ready, visit }: Options) {
  const client = useApiClient();
  const cache = useQueryClient();
  const mount = useId();
  const online = useOverviewOnline();
  const live = ready && online && !visit.refused;
  const readinessAllowed = live && canReadReadiness(permissions);
  const [gate] = useState(createRetryGate);

  useLayoutEffect(() => {
    gate.setMounted(true);
    return () => {
      gate.setMounted(false);
      cache.removeQueries({ queryKey: overviewScopePrefix(scopeKey, mount) });
    };
  }, [cache, gate, scopeKey, mount]);

  useLayoutEffect(() => {
    if (!live) {
      cache.removeQueries({ queryKey: overviewScopePrefix(scopeKey, mount) });
    }
  }, [cache, scopeKey, mount, live]);

  const capabilities = useQuery({
    queryKey: overviewKey(scopeKey, mount, 'capabilities'),
    enabled: live,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
    queryFn: async ({ signal }) => {
      try {
        return await getWorkspaceWriteCapabilities(client, workspaceId, { signal });
      } catch (error) {
        if (isPrivateReadRefusal(error)) visit.refuse();
        throw error;
      }
    },
  });

  const readiness = useQuery({
    queryKey: overviewKey(scopeKey, mount, 'readiness'),
    enabled: readinessAllowed,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
    queryFn: async ({ signal }) => {
      try {
        return await getReceiptHealth(client, { workspaceId }, { signal });
      } catch (error) {
        if (isPrivateReadRefusal(error)) visit.refuse();
        throw error;
      }
    },
  });

  // Decided during render, so a mismatched answer is never drawn: other permissions, or another business, mean stale access.
  const capabilityAnswer = capabilities.data;
  const readinessAnswer = readiness.data;
  const accessChanged =
    (capabilityAnswer !== undefined &&
      (!samePermissions(capabilityAnswer.permissions, permissions) ||
        !isSameWorkspaceId(capabilityAnswer.workspaceId, workspaceId))) ||
    (readinessAnswer !== undefined && !isSameWorkspaceId(readinessAnswer.workspaceId, workspaceId));

  const { refuse } = visit;
  useLayoutEffect(() => {
    if (accessChanged) refuse();
  }, [accessChanged, refuse]);

  /** Builds the retry of one read, bound to the identity of this render and checked against the current one when pressed. */
  function guardedRetry(name: OverviewReadName, query: UseQueryResult<unknown>) {
    const bound = { client, scopeKey, workspaceId, visit };
    const queryKey = overviewKey(scopeKey, mount, name);
    return () => {
      // Checked at the moment of pressing, not from the last render: an offline event that no render has seen yet must stop it.
      if (!onlineManager.isOnline()) return;
      const exact = cache.getQueryCache().find({ queryKey, exact: true });
      if (exact?.state.status !== 'error' || exact.state.fetchStatus !== 'idle') return;
      if (gate.allows(bound, name)) void query.refetch();
    };
  }

  const shown = live && !accessChanged;
  const capabilityState = resolveReadState<WorkspaceWriteCapabilities>(
    capabilities,
    shown,
    online,
    guardedRetry('capabilities', capabilities)
  );
  const readinessState = resolveReadState<ReceiptHealth>(
    readiness,
    shown && readinessAllowed,
    online,
    guardedRetry('readiness', readiness)
  );

  useLayoutEffect(() => {
    gate.publish({
      client,
      scopeKey,
      workspaceId,
      live: shown,
      readinessAllowed: shown && readinessAllowed,
      kinds: { capabilities: capabilityState.kind, readiness: readinessState.kind },
    });
  });

  return {
    capabilities: capabilityState,
    readiness: readinessState,
    readinessAllowed: canReadReadiness(permissions),
    accessChanged,
  };
}
