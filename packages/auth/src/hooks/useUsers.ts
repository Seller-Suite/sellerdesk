import { ApiError, toApiError, useApiClient } from '@repo/api-client';
import { useQuery } from '@tanstack/react-query';

import type { AdminReadScope } from '../types';
import { adminUsersScopeQueryKey } from '../utils';
import { isAdminReadRefusal, StaleAdminRead, type AdminReadVisit } from './useAdminReadVisit';

/**
 * Loads one page of users for one administrator session and client. The key isolates account, session, client and page,
 * the data lives in memory only (gcTime 0), and a read that was aborted, outlived its visit or was refused is discarded
 * before and after the request, and nothing is read while the host's session is not settled. A 401, 403 or 404 latches the visit and is never retried, even when it arrives late.
 */
export function useUsers(
  scope: AdminReadScope,
  page: number,
  visit: AdminReadVisit,
  ready: boolean
) {
  const client = useApiClient();

  return useQuery({
    queryKey: [...adminUsersScopeQueryKey(scope), page],
    enabled: ready && !visit.refused,
    staleTime: 0,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      if (signal.aborted || !visit.isCurrent()) throw new StaleAdminRead();
      const response = await client.api.auth.admin.users.$get(
        { query: { page: String(page) } },
        { init: { signal } }
      );
      if (!response.ok) {
        const failure = await toApiError(response);
        if (isAdminReadRefusal(failure)) visit.refuse();
        throw failure;
      }
      const users = await response.json();
      if (signal.aborted || !visit.isCurrent()) throw new StaleAdminRead();
      return users;
    },
    retry: (failures, error) =>
      visit.isCurrent() &&
      !(error instanceof StaleAdminRead) &&
      !(error instanceof ApiError && error.status < 500) &&
      failures < 2,
  });
}
