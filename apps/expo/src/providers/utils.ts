import { ApiError } from '@repo/api-client';
import type { QueryClient, QueryKey } from '@tanstack/react-query';

import { MAX_QUERY_RETRIES, WORKSPACE_ID_KEY_INDEX } from './constants';

// Decides whether a failed query is tried again: network errors, 5xx and 429 only, up to the bounded count.
export function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  if (failureCount >= MAX_QUERY_RETRIES) return false;
  if (error instanceof ApiError) return error.status >= 500 || error.status === 429;
  return true;
}

// Tells whether a query key is scoped to a workspace other than the given one.
export function isScopedToOtherWorkspace(queryKey: QueryKey, workspaceId: string): boolean {
  const scopedId = queryKey[WORKSPACE_ID_KEY_INDEX];
  return typeof scopedId === 'string' && scopedId !== workspaceId;
}

// Removes cached queries that belong to a different workspace so one business never sees another's data.
export function clearQueriesForOtherWorkspaces(queryClient: QueryClient, workspaceId: string) {
  queryClient.removeQueries({
    predicate: (query) => isScopedToOtherWorkspace(query.queryKey, workspaceId),
  });
}
