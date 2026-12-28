import { getOrder, listOrders, useApiClient } from '@repo/api-client';
import type { ListOrdersQuery } from '@repo/contracts';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';

/** Keeps pages isolated by signed-in user, active workspace and filters. */
export function useOrderList(userId: string, workspaceId: string, query: ListOrdersQuery) {
  const client = useApiClient();
  return useInfiniteQuery({
    queryKey: ['orders', userId, workspaceId, query],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      listOrders(client, workspaceId, { ...query, cursor: pageParam }, { signal }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    gcTime: 0,
  });
}

/** Fetches a detail snapshot only while its workspace-scoped view is mounted. */
export function useOrderDetail(userId: string, workspaceId: string, orderId: string) {
  const client = useApiClient();
  return useQuery({
    queryKey: ['order-detail', userId, workspaceId, orderId],
    queryFn: ({ signal }) => getOrder(client, workspaceId, orderId, { signal }),
    gcTime: 0,
  });
}
