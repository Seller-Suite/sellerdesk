import { getMemberManagement, useApiClient } from '@repo/api-client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useLayoutEffect, useRef } from 'react';

import { isPrivateReadRefusal, type PrivateReadVisit } from '@/providers/usePrivateReadVisit';

import { memberManagementKey } from '../utils';

/**
 * Loads the roster for one authorization visit. The query lives only while this view is mounted, the visit is
 * allowed to read and the session is ready; it is dropped at once otherwise (no cache time), so no names
 * outlive the access that fetched them. A real refusal, even one that arrives late, latches the visit.
 * `current` tells a retained callback whether the roster on screen is still the live, fully loaded one.
 */
export function useMemberManagement({
  scopeKey,
  workspaceId,
  ready,
  visit,
}: {
  scopeKey: string;
  workspaceId: string;
  ready: boolean;
  visit: PrivateReadVisit;
}) {
  const client = useApiClient();
  const cache = useQueryClient();
  const mount = useId();
  const key = memberManagementKey(scopeKey, mount);
  const active = useRef(false);
  const readyNow = useRef(ready);

  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      cache.removeQueries({ queryKey: memberManagementKey(scopeKey, mount), exact: true });
    };
  }, [cache, scopeKey, mount]);

  useLayoutEffect(() => {
    readyNow.current = ready;
    if (!ready || visit.refused) {
      cache.removeQueries({ queryKey: memberManagementKey(scopeKey, mount), exact: true });
    }
  }, [cache, scopeKey, mount, ready, visit.refused]);

  const query = useQuery({
    queryKey: key,
    enabled: ready && !visit.refused,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
    queryFn: async ({ signal }) => {
      try {
        return await getMemberManagement(client, workspaceId, { signal });
      } catch (error) {
        // A request that outlives its view can still carry a real refusal for this visit.
        if (isPrivateReadRefusal(error)) {
          visit.refuse();
        }
        throw error;
      }
    },
  });

  /** True only while this view, visit and session are live and the roster shown is the settled, successful one. */
  function current() {
    const state = cache.getQueryState(key);
    return (
      active.current &&
      readyNow.current &&
      visit.isCurrent() &&
      state?.status === 'success' &&
      state.fetchStatus === 'idle' &&
      state.data === query.data
    );
  }

  /** True while this view is mounted, the session and selection are ready and the visit is not refused. */
  function isActive() {
    return active.current && readyNow.current && visit.isCurrent();
  }

  return { query, current, isActive };
}
