import { listCatalogProducts, listCatalogVariants, useApiClient } from '@repo/api-client';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useLayoutEffect, useRef } from 'react';

import { isPrivateReadRefusal, type PrivateReadVisit } from '@/providers/usePrivateReadVisit';

const clientIds = new WeakMap<object, number>();
let nextClientId = 0;

/** Distinguish replacement transports without putting a client or credentials in the key. */
export function useCatalogClientId() {
  const client = useApiClient();
  if (!clientIds.has(client)) clientIds.set(client, ++nextClientId);
  return clientIds.get(client);
}

/** Keep one private query for this mounted filter and revoke its handlers on teardown. */
export function useCatalogProducts(
  scope: string,
  workspaceId: string,
  search: string,
  visit: PrivateReadVisit,
  isReadCurrent?: () => boolean
) {
  const client = useApiClient();
  const cache = useQueryClient();
  const mount = useId();
  const key = ['catalog-products', scope, mount, search];
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      cache.removeQueries({ queryKey: ['catalog-products', scope, mount, search], exact: true });
    };
  }, [cache, scope, mount, search]);
  const query = useInfiniteQuery({
    queryKey: key,
    enabled: !visit.refused,
    ...(isReadCurrent ? { networkMode: 'always' as const } : {}),
    retry: false,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) => {
      try {
        if (isReadCurrent && (signal.aborted || !isReadCurrent()))
          throw new Error('Catalog read retired.');
        const page = await listCatalogProducts(
          client,
          workspaceId,
          { limit: 25, q: search || undefined, cursor: pageParam },
          { signal }
        );
        if (isReadCurrent && (signal.aborted || !isReadCurrent()))
          throw new Error('Catalog read retired.');
        return page;
      } catch (error) {
        // A retired filter can still receive a real refusal for the same authorization visit.
        if (isPrivateReadRefusal(error)) {
          active.current = false;
          visit.refuse();
        }
        throw error;
      }
    },
    getNextPageParam: (page, _pages, _param, params) =>
      page.cursor && !params.includes(page.cursor) ? page.cursor : undefined,
    gcTime: 0,
  });

  // Reject callbacks retained from older results or invoked during another request.
  function current() {
    const state = cache.getQueryState(key);
    return (
      active.current &&
      visit.isCurrent() &&
      (isReadCurrent?.() ?? true) &&
      state?.fetchStatus === 'idle' &&
      state.data === query.data &&
      state.error === query.error
    );
  }
  const products = new Map(
    (isReadCurrent?.() ?? true)
      ? query.data?.pages.flatMap((page) => page.items.map((item) => [item.id, item] as const))
      : undefined
  );
  return { query, current, products, isActive: () => active.current && visit.isCurrent() };
}

/** Private variant drill for the selected product, with the same revocation rules as Products. */
export function useCatalogVariants(
  scope: string,
  workspaceId: string,
  search: string,
  productId: string,
  visit: PrivateReadVisit,
  isReadCurrent?: () => boolean
) {
  const client = useApiClient();
  const cache = useQueryClient();
  const mount = useId();
  const key = ['catalog-variants', scope, mount, productId, search];
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      cache.removeQueries({
        queryKey: ['catalog-variants', scope, mount, productId, search],
        exact: true,
      });
    };
  }, [cache, scope, mount, productId, search]);
  const query = useInfiniteQuery({
    queryKey: key,
    enabled: !visit.refused,
    // The guarded staged host must never queue a private read for reconnect.
    ...(isReadCurrent ? { networkMode: 'always' as const } : {}),
    retry: false,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) => {
      try {
        if (isReadCurrent && (signal.aborted || !isReadCurrent()))
          throw new Error('Catalog read retired.');
        const page = await listCatalogVariants(
          client,
          workspaceId,
          { limit: 25, q: search || undefined, productId, cursor: pageParam },
          { signal }
        );
        if (isReadCurrent && (signal.aborted || !isReadCurrent()))
          throw new Error('Catalog read retired.');
        if (page.items.some((item) => item.productId.toLowerCase() !== productId.toLowerCase())) {
          throw new Error('Invalid product variant response');
        }
        return page;
      } catch (error) {
        // A retired filter can still receive a real refusal for the same authorization visit.
        if (isPrivateReadRefusal(error)) {
          active.current = false;
          visit.refuse();
        }
        throw error;
      }
    },
    getNextPageParam: (page, _pages, _param, params) =>
      page.cursor && !params.includes(page.cursor) ? page.cursor : undefined,
    gcTime: 0,
  });
  function current() {
    const state = cache.getQueryState(key);
    return (
      active.current &&
      visit.isCurrent() &&
      (isReadCurrent?.() ?? true) &&
      state?.fetchStatus === 'idle' &&
      state.data === query.data &&
      state.error === query.error
    );
  }
  const variants = new Map(
    (isReadCurrent?.() ?? true)
      ? query.data?.pages.flatMap((page) => page.items.map((item) => [item.id, item] as const))
      : undefined
  );
  return { query, current, variants, isActive: () => active.current && visit.isCurrent() };
}
