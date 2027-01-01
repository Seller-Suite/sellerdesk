import {
  createScopedApiClient,
  listOrders,
  searchOrders,
  useApiClient,
  type ApiClient,
} from '@repo/api-client';
import type { ListOrdersQuery } from '@repo/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';

import { isOrderReadRefusal, StaleOrdersReadError } from './utils';

/** One refusal latch per authorization visit, independent of the filters and views that come and go inside it. */
export function useOrderAccessVisit(onDenied?: () => void) {
  const [refused, setRefused] = useState(false);
  const active = useRef(false);
  const latched = useRef(false);
  const listener = useRef(onDenied);
  useLayoutEffect(() => {
    listener.current = onDenied;
  }, [onDenied]);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  // Latches the first refusal of a still-mounted visit; a retired visit ignores late refusals.
  const refuse = useCallback(() => {
    if (!active.current || latched.current) return;
    latched.current = true;
    setRefused(true);
    listener.current?.();
  }, []);
  // True while this visit is mounted and no refusal has been latched.
  const isCurrent = useCallback(() => active.current && !latched.current, []);
  return { refused, refuse, isCurrent };
}

export type OrderAccessVisit = ReturnType<typeof useOrderAccessVisit>;

/** Reports whether this exact component instance is still mounted; a retained callback from a retired instance sees false. */
export function useMountedGate() {
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return useCallback(() => mounted.current, []);
}

const clientIds = new WeakMap<object, number>();
let nextClientId = 0;

/** Distinguish replacement transports without putting a client or credentials in a key. */
export function useOrderClientId() {
  const client = useApiClient();
  if (!clientIds.has(client)) clientIds.set(client, ++nextClientId);
  return clientIds.get(client);
}

/**
 * Keeps pages isolated by the authorization visit key and filters; a real refusal reaches the visit from any filter.
 * `generation` is the render's monotonic applied-filter generation, captured by the read itself and checked through
 * `isLive` before dispatch and again before a page is delivered, so a read, retry or page that belongs to an earlier
 * filter sends and delivers nothing, even if that filter later returns.
 */
export function useOrderList(
  scopeKey: string,
  workspaceId: string,
  query: ListOrdersQuery,
  enabled: boolean,
  visit: OrderAccessVisit,
  isLive: (generation: number) => boolean,
  generation: number,
  search?: string,
  scoped?: { opening: string | null; client: ApiClient | null }
) {
  const rootClient = useApiClient();
  const client = scoped ? scoped.client : rootClient;
  const active =
    enabled && client !== null && (!scoped || scoped.opening !== null) && !visit.refused;
  return useInfiniteQuery({
    // Search text stays in this in-memory, zero-GC cache; it is never part of a request URL.
    // A disabled observer still creates a cache entry. Do not recreate a private key
    // (workspace, visit, filters or submitted search) while the stable visit is inactive.
    queryKey: active
      ? [
          'orders',
          'list',
          workspaceId,
          scopeKey,
          query,
          search,
          ...(scoped ? [scoped.opening] : []),
        ]
      : ['inactive-query', 'directory-list'],
    enabled: active,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) => {
      // Dispatch only for the current instance and authorization visit; a retained query sends nothing.
      if (!active || !client || !isLive(generation)) throw new StaleOrdersReadError();
      const requestClient = scoped
        ? createScopedApiClient(client, () => !signal.aborted && isLive(generation))
        : client;
      if (!requestClient) throw new StaleOrdersReadError();
      try {
        const page = search
          ? await searchOrders(
              requestClient,
              workspaceId,
              { ...query, search, cursor: pageParam },
              { signal }
            )
          : await listOrders(
              requestClient,
              workspaceId,
              { ...query, cursor: pageParam },
              { signal }
            );
        // A result that returns after its instance or visit was retired is dropped, never delivered.
        if (!isLive(generation)) throw new StaleOrdersReadError();
        return page;
      } catch (error) {
        // A retired filter can still receive a real refusal for the same authorization visit.
        if (isOrderReadRefusal(error)) visit.refuse();
        throw error;
      }
    },
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    gcTime: 0,
  });
}
