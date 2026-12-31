import type { InfiniteData, QueryClient, QueryKey } from '@tanstack/react-query';

import { reconcileFirstPage } from './utils';

/** Refreshes just the head of the current observed query; retains a tail only with a matching cursor boundary. */
export async function refreshInboxFirstPage<Page extends { cursor: string | null }>({
  queryClient,
  queryKey,
  read,
  next,
  isCurrent,
  requestedAt,
}: {
  queryClient: QueryClient;
  queryKey: QueryKey;
  read: (pageParam: string | undefined, signal: AbortSignal) => Promise<Page>;
  next: (
    page: Page,
    pages: Page[],
    pageParam: string | undefined,
    pageParams: (string | undefined)[]
  ) => string | undefined;
  isCurrent: () => boolean;
  requestedAt?: number | null;
}) {
  // The exact query must still be observed/current and idle. A load-more or initial read takes precedence.
  const originalQuery = queryClient.getQueryCache().find({ queryKey, exact: true });
  const before = queryClient.getQueryState(queryKey);
  if (!isCurrent() || !originalQuery || before?.fetchStatus !== 'idle') return;
  if (requestedAt != null && before.status === 'success' && before.dataUpdatedAt >= requestedAt)
    return;
  const previous = queryClient.getQueryData<InfiniteData<Page, string | undefined>>(queryKey);
  const result = await queryClient.fetchInfiniteQuery({
    queryKey,
    initialPageParam: undefined as string | undefined,
    // Even if the query engine defers dispatch to a later microtask, use only the exact live registration.
    queryFn: async ({ pageParam, signal }) => {
      if (!isCurrent() || signal.aborted) throw new Error('The inbox reader is retired.');
      const page = await read(pageParam, signal);
      if (!isCurrent() || signal.aborted) throw new Error('The inbox reader is retired.');
      return page;
    },
    getNextPageParam: next,
    pages: 1,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    networkMode: 'always',
  });
  // No post-await cache write for retired, refused, disconnected or replaced readers.
  if (!isCurrent() || queryClient.getQueryCache().find({ queryKey, exact: true }) !== originalQuery)
    return;
  const state = queryClient.getQueryState<InfiniteData<Page, string | undefined>>(queryKey);
  const fresh = state?.data?.pages[0];
  if (state?.status !== 'success' || state.fetchStatus !== 'idle' || !fresh || !result.pages[0])
    return;
  // The result and cache describe the same completed one-page read; a newer pagination flight would not be idle.
  if (state.data?.pages.length !== 1 || state.dataUpdateCount !== before.dataUpdateCount + 1)
    return;
  const merged = reconcileFirstPage(fresh, previous);
  if (merged.pages.length > 1)
    queryClient.setQueryData(queryKey, merged, { updatedAt: state.dataUpdatedAt });
}
