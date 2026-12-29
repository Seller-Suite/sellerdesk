import { listOrders, searchOrders, useApiClient } from '@repo/api-client';
import type { ListOrdersQuery, Permission } from '@repo/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';

/** Keeps pages isolated by signed-in user, active workspace and filters. */
export function useOrderList(
  userId: string,
  workspaceId: string,
  permissions: readonly Permission[],
  query: ListOrdersQuery,
  enabled: boolean,
  search?: string
) {
  const client = useApiClient();
  return useInfiniteQuery({
    // Search text stays in this in-memory, zero-GC cache; it is never part of a request URL.
    queryKey: ['orders', 'list', workspaceId, userId, [...permissions].sort(), query, search],
    enabled,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      search
        ? searchOrders(client, workspaceId, { ...query, search, cursor: pageParam }, { signal })
        : listOrders(client, workspaceId, { ...query, cursor: pageParam }, { signal }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    gcTime: 0,
  });
}
