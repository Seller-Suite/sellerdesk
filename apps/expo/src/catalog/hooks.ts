import {
  createScopedApiClient,
  listCatalogProducts,
  listCatalogVariants,
  useApiClient,
} from '@repo/api-client';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useLayoutEffect, useState, useSyncExternalStore } from 'react';

import { isPrivateReadRefusal, type PrivateReadVisit } from '@/providers/usePrivateReadVisit';

const clientIds = new WeakMap<object, number>();
let nextClientId = 0;

/** Distinguish replacement transports without putting a client or credentials in the key. */
export function useCatalogClientId() {
  const client = useApiClient();
  if (!clientIds.has(client)) clientIds.set(client, ++nextClientId);
  return clientIds.get(client);
}

let nextReadRegistration = 0;
const noRegistration = () => null;
function createReadRegistration() {
  let current: number | null = null;
  const listeners = new Set<() => void>();
  function publish(token: number | null) {
    current = token;
    for (const listener of listeners) listener();
  }
  return {
    getSnapshot: () => current,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    commit(token: number) {
      publish(token);
    },
    retire(token: number | null) {
      if (current === token && current !== null) publish(null);
    },
  };
}
/** Each committed filter mount owns a fresh registration, including StrictMode replay. */
function useCatalogReadRegistration(keyParts: readonly (string | undefined)[], identity: string) {
  const cache = useQueryClient();
  const [source] = useState(createReadRegistration);
  const registration = useSyncExternalStore(source.subscribe, source.getSnapshot, noRegistration);
  useLayoutEffect(() => {
    const token = ++nextReadRegistration;
    source.commit(token);
    const queryKey = [...keyParts, token];
    return () => {
      source.retire(token);
      cache.removeQueries({ queryKey, exact: true });
      // React Query creates a disabled placeholder before the committed registration.
      // Its zero-delay GC is asynchronous: retire its exact private key as well.
      cache.removeQueries({ queryKey: [...keyParts, null], exact: true });
    };
    // identity is the canonical serialization of these static query key parts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cache, identity, source]);
  return {
    key: [...keyParts, registration],
    registered: registration !== null,
    current: () => registration !== null && source.getSnapshot() === registration,
    retire: () => source.retire(registration),
  };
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
  const parts = ['catalog-products', scope, mount, search];
  const registration = useCatalogReadRegistration(parts, JSON.stringify(parts));
  const key = registration.key;
  const readCurrent = () =>
    registration.current() && visit.isCurrent() && (isReadCurrent?.() ?? true);
  const query = useInfiniteQuery({
    queryKey: key,
    enabled: registration.registered && !visit.refused,
    ...(isReadCurrent ? { networkMode: 'always' as const } : {}),
    retry: false,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) => {
      try {
        const isRequestCurrent = () => !signal.aborted && readCurrent();
        if (!isRequestCurrent()) throw new Error('Catalog read retired.');
        const scopedClient = createScopedApiClient(client, isRequestCurrent);
        if (!scopedClient) throw new Error('Catalog read authority unavailable.');
        const page = await listCatalogProducts(
          scopedClient,
          workspaceId,
          { limit: 25, q: search || undefined, cursor: pageParam },
          { signal }
        );
        if (!isRequestCurrent()) throw new Error('Catalog read retired.');
        return page;
      } catch (error) {
        // A retired filter can still receive a real refusal for the same authorization visit.
        if (isPrivateReadRefusal(error)) {
          registration.retire();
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
  const renderedState = cache.getQueryState(key);
  function current() {
    const state = cache.getQueryState(key);
    return (
      readCurrent() &&
      state?.dataUpdateCount === renderedState?.dataUpdateCount &&
      state?.errorUpdateCount === renderedState?.errorUpdateCount &&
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
  return { query, current, products, isActive: readCurrent };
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
  const parts = ['catalog-variants', scope, mount, productId, search];
  const registration = useCatalogReadRegistration(parts, JSON.stringify(parts));
  const key = registration.key;
  const readCurrent = () =>
    registration.current() && visit.isCurrent() && (isReadCurrent?.() ?? true);
  const query = useInfiniteQuery({
    queryKey: key,
    enabled: registration.registered && !visit.refused,
    // The guarded staged host must never queue a private read for reconnect.
    ...(isReadCurrent ? { networkMode: 'always' as const } : {}),
    retry: false,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) => {
      try {
        const isRequestCurrent = () => !signal.aborted && readCurrent();
        if (!isRequestCurrent()) throw new Error('Catalog read retired.');
        const scopedClient = createScopedApiClient(client, isRequestCurrent);
        if (!scopedClient) throw new Error('Catalog read authority unavailable.');
        const page = await listCatalogVariants(
          scopedClient,
          workspaceId,
          { limit: 25, q: search || undefined, productId, cursor: pageParam },
          { signal }
        );
        if (!isRequestCurrent()) throw new Error('Catalog read retired.');
        if (page.items.some((item) => item.productId.toLowerCase() !== productId.toLowerCase())) {
          throw new Error('Invalid product variant response');
        }
        return page;
      } catch (error) {
        // A retired filter can still receive a real refusal for the same authorization visit.
        if (isPrivateReadRefusal(error)) {
          registration.retire();
          visit.refuse();
        }
        throw error;
      }
    },
    getNextPageParam: (page, _pages, _param, params) =>
      page.cursor && !params.includes(page.cursor) ? page.cursor : undefined,
    gcTime: 0,
  });
  const renderedState = cache.getQueryState(key);
  function current() {
    const state = cache.getQueryState(key);
    return (
      readCurrent() &&
      state?.dataUpdateCount === renderedState?.dataUpdateCount &&
      state?.errorUpdateCount === renderedState?.errorUpdateCount &&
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
  return { query, current, variants, isActive: readCurrent };
}
