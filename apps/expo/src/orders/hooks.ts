import { listOrders, searchOrders, useApiClient } from '@repo/api-client';
import type { ListOrdersQuery } from '@repo/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';

import { isOrderReadRefusal } from './utils';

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

/** Keeps pages isolated by the authorization visit key and filters; a real refusal reaches the visit from any filter. */
export function useOrderList(
  scopeKey: string,
  workspaceId: string,
  query: ListOrdersQuery,
  enabled: boolean,
  visit: OrderAccessVisit,
  search?: string
) {
  const client = useApiClient();
  return useInfiniteQuery({
    // Search text stays in this in-memory, zero-GC cache; it is never part of a request URL.
    queryKey: ['orders', 'list', workspaceId, scopeKey, query, search],
    enabled: enabled && !visit.refused,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) => {
      try {
        return search
          ? await searchOrders(
              client,
              workspaceId,
              { ...query, search, cursor: pageParam },
              { signal }
            )
          : await listOrders(client, workspaceId, { ...query, cursor: pageParam }, { signal });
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
