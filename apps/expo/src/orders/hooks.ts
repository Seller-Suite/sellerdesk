import { listOrders, useApiClient } from '@repo/api-client';
import type { ListOrdersQuery, Permission } from '@repo/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';

/** Keeps pages isolated by signed-in user, active workspace and filters. */
export function useOrderList(
  userId: string,
  workspaceId: string,
  permissions: readonly Permission[],
  query: ListOrdersQuery,
  enabled: boolean
) {
  const client = useApiClient();
  return useInfiniteQuery({
    queryKey: ['orders', 'list', workspaceId, userId, [...permissions].sort(), query],
    enabled,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      listOrders(client, workspaceId, { ...query, cursor: pageParam }, { signal }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    gcTime: 0,
  });
}
