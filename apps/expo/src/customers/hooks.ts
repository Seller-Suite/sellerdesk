import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useLayoutEffect, useRef } from 'react';

import { isPrivateReadRefusal, type PrivateReadVisit } from '@/providers/usePrivateReadVisit';

import type { CustomerDirectoryReader, CustomerDirectoryScope } from './types';
import { customerScopeKey, parseCustomerDetail, parseCustomerListPage } from './utils';

/**
 * Loads the customer list, optionally narrowed by one explicitly submitted search, a page at a time.
 * Keys isolate user, session, client, workspace, permission set and term in memory only; nothing is persisted
 * (gcTime 0) and neither the term nor a cursor ever enters a URL. A 401, 403 or 404 from any list or search
 * request, including one for a retired term, latches the whole visit.
 */
export function useCustomerList(
  scope: CustomerDirectoryScope,
  reader: CustomerDirectoryReader,
  search: string | null,
  visit: PrivateReadVisit
) {
  return useInfiniteQuery({
    queryKey: [...customerScopeKey(scope), 'list', search],
    enabled: !visit.refused,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) => {
      try {
        return parseCustomerListPage(
          await reader.listCustomers(
            scope.workspaceId,
            { ...(search === null ? {} : { search }), ...(pageParam ? { cursor: pageParam } : {}) },
            { signal }
          )
        );
      } catch (error) {
        if (isPrivateReadRefusal(error)) visit.refuse();
        throw error;
      }
    },
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    gcTime: 0,
    retry: false,
  });
}

/**
 * Loads one customer; the response must be for the requested id and is dropped from memory when unused. A 404 is
 * not proven to concern only this customer (the same route answers 404 for an unreadable workspace), so any
 * 401, 403 or 404 latches the visit.
 */
export function useCustomerDetail(
  scope: CustomerDirectoryScope,
  reader: CustomerDirectoryReader,
  customerId: string | null,
  visit: PrivateReadVisit
) {
  return useQuery({
    queryKey: [...customerScopeKey(scope), 'detail', customerId],
    enabled: customerId !== null && !visit.refused,
    queryFn: async ({ signal }) => {
      try {
        return parseCustomerDetail(
          await reader.getCustomer(scope.workspaceId, customerId ?? '', { signal }),
          customerId ?? ''
        );
      } catch (error) {
        if (isPrivateReadRefusal(error)) visit.refuse();
        throw error;
      }
    },
    gcTime: 0,
    retry: false,
  });
}

/**
 * Returns a check that is true only for the latest committed render of a mounted, still-authorized visit, so a
 * callback a native list or form retained from an earlier render, a retired visit or a refused visit does nothing.
 */
export function useCurrentRenderCheck(visit: PrivateReadVisit, accessLost: boolean) {
  const registration = useRef<object | undefined>(undefined);
  const renderToken = {};
  useLayoutEffect(() => {
    registration.current = renderToken;
    return () => {
      registration.current = undefined;
    };
  });
  return () => visit.isCurrent() && !accessLost && registration.current === renderToken;
}
