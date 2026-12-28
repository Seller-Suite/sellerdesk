import { listCatalogProducts, listCatalogVariants, useApiClient } from '@repo/api-client';
import { useInfiniteQuery } from '@tanstack/react-query';

/** Pages catalog products; cache keys isolate user, workspace and applied search. */
export function useCatalogProducts(userId: string, workspaceId: string, search: string) {
  const client = useApiClient();
  return useInfiniteQuery({
    queryKey: ['catalog-products', userId, workspaceId, search],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      listCatalogProducts(
        client,
        workspaceId,
        { limit: 25, q: search || undefined, cursor: pageParam },
        { signal }
      ),
    getNextPageParam: (page) => page.cursor ?? undefined,
    gcTime: 0,
  });
}

/** Pages the inventory for this workspace or selected product; stock is never derived in the client. */
export function useCatalogVariants(
  userId: string,
  workspaceId: string,
  search: string,
  productId?: string
) {
  const client = useApiClient();
  return useInfiniteQuery({
    queryKey: ['catalog-variants', userId, workspaceId, productId, search],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      listCatalogVariants(
        client,
        workspaceId,
        { limit: 25, q: search || undefined, productId, cursor: pageParam },
        { signal }
      ),
    getNextPageParam: (page) => page.cursor ?? undefined,
    gcTime: 0,
  });
}
