import type { QueryClient } from '@tanstack/react-query';

import { ERASURE_IMPACT_KEY_INDEX, ERASURE_IMPACT_QUERY_KEY } from './constants';

/**
 * Query key of one visit's erasure impact. The workspace id sits at index 2, then the whole visit scope
 * (user, session, client revision, permissions, customer), so one visit's answer is never read by another.
 */
export function erasureImpactQueryKey(workspaceId: string, scopeKey: string) {
  return [...ERASURE_IMPACT_QUERY_KEY, workspaceId, scopeKey] as const;
}

/** Cancels and removes exactly one visit's cached answer; the removal itself is synchronous. */
export async function removeErasureImpactVisit(
  queryClient: QueryClient,
  queryKey: readonly unknown[]
) {
  const cancelled = queryClient.cancelQueries({ queryKey, exact: true });
  queryClient.removeQueries({ queryKey, exact: true });
  await cancelled;
}

/**
 * Drops what a refusal says the member may no longer see: a lost session (401) clears every cached review,
 * a lost permission (403) clears the workspace's, and a missing customer (404) clears that visit's.
 */
export async function removeErasureImpactAfterRefusal(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
  status: number
) {
  const isAffected = (candidate: readonly unknown[]) => {
    if (candidate[0] !== ERASURE_IMPACT_QUERY_KEY[0]) return false;
    if (status === 401) return true;
    if (status === 403)
      return (
        candidate[ERASURE_IMPACT_KEY_INDEX.workspace] ===
        queryKey[ERASURE_IMPACT_KEY_INDEX.workspace]
      );
    return candidate[ERASURE_IMPACT_KEY_INDEX.scope] === queryKey[ERASURE_IMPACT_KEY_INDEX.scope];
  };
  const cancelled = queryClient.cancelQueries({ predicate: (query) => isAffected(query.queryKey) });
  queryClient.removeQueries({ predicate: (query) => isAffected(query.queryKey) });
  await cancelled;
}

/** Removes every cached review that belongs to a visit other than the current one. */
export async function removeErasureImpactOutsideVisit(
  queryClient: QueryClient,
  queryKey: readonly unknown[]
) {
  const isOutside = (candidate: readonly unknown[]) =>
    candidate[0] === ERASURE_IMPACT_QUERY_KEY[0] &&
    candidate[ERASURE_IMPACT_KEY_INDEX.scope] !== queryKey[ERASURE_IMPACT_KEY_INDEX.scope];
  const cancelled = queryClient.cancelQueries({ predicate: (query) => isOutside(query.queryKey) });
  queryClient.removeQueries({ predicate: (query) => isOutside(query.queryKey) });
  await cancelled;
}
