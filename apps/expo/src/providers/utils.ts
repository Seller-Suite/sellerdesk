import { ApiError } from '@repo/api-client';
import type { QueryClient, QueryKey } from '@tanstack/react-query';

import {
  MAX_QUERY_RETRIES,
  WORKSPACE_ID_KEY_INDEX,
  WORKSPACE_SCOPED_QUERY_ROOTS,
} from './constants';

// Decides whether a failed query is tried again: a network failure (fetch rejects with a TypeError) or a 5xx/429 response, up to the bounded count.
export function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  if (failureCount >= MAX_QUERY_RETRIES) return false;
  if (error instanceof ApiError) return error.status >= 500 || error.status === 429;
  return error instanceof TypeError;
}

// Tells whether a query key is workspace-scoped and belongs to a workspace other than the given one; with no workspace, every scoped key is "other".
export function isScopedToOtherWorkspace(
  queryKey: QueryKey,
  workspaceId: string | undefined
): boolean {
  if (!WORKSPACE_SCOPED_QUERY_ROOTS.includes(queryKey[0])) return false;
  const scopedId = queryKey[WORKSPACE_ID_KEY_INDEX];
  return typeof scopedId === 'string' && scopedId !== workspaceId;
}

// Removes cached queries that belong to a different workspace so one business never sees another's data.
// Passing undefined removes every workspace-scoped query, for when no business is selected any more.
export function clearQueriesForOtherWorkspaces(
  queryClient: QueryClient,
  workspaceId: string | undefined
) {
  queryClient.removeQueries({
    predicate: (query) => isScopedToOtherWorkspace(query.queryKey, workspaceId),
  });
}
