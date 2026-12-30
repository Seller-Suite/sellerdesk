import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef } from 'react';

import type { OrderTarget } from '../api/orderRequests';
import {
  buildAccessScopeKey,
  canReadOrders,
  createNoReadAccessError,
  isOrderTargetComplete,
} from '../utils';

import { orderDetailQueryKey, paymentHistoryQueryKey } from './orderQueryKeys';

/** The access scope each query client last served, so an answer that belongs to an earlier scope can be told apart. */
const activeAccessScopeByClient = new WeakMap<QueryClient, string>();

/** What a mutation records when it starts: the scope it was sent under and the order detail it will refresh. */
export type OrderMutationStart = {
  accessScope: string;
  registration: object;
  detailQueryKey: ReturnType<typeof orderDetailQueryKey>;
  historyQueryKey: ReturnType<typeof paymentHistoryQueryKey>;
};

/** Start and finish checks that keep an order mutation inside the user, workspace and role that sent it. */
export type OrderMutationGuard = {
  /** Records the sending scope; throws a refusal, before any request, when the target is incomplete, unreadable or no longer current. */
  begin: () => OrderMutationStart;
  /** Refreshes the order detail after the server answered, but only while the sending scope is still the one in use. */
  finish: (
    start: OrderMutationStart | undefined,
    refreshHistory?: boolean
  ) => Promise<void> | undefined;
};

/**
 * Registers the target's user, workspace and role as the scope now served and returns the guard for mutations in it.
 * A mutation captures its scope when it starts, so an answer that arrives after the user, workspace or role
 * changed refreshes nothing; the next scope starts from its own reads.
 */
export function useOrderMutationGuard(target: OrderTarget): OrderMutationGuard {
  const queryClient = useQueryClient();
  const accessScope = buildAccessScopeKey(target);
  const canSend = isOrderTargetComplete(target) && canReadOrders(target.permissions);
  const detailQueryKey = orderDetailQueryKey(target);
  const historyQueryKey = paymentHistoryQueryKey(target);
  const registration = useMemo(() => ({ accessScope }), [accessScope]);
  const mountedRegistration = useRef<object | null>(null);

  useEffect(() => {
    activeAccessScopeByClient.set(queryClient, accessScope);
    mountedRegistration.current = registration;
    return () => {
      mountedRegistration.current = null;
    };
  }, [queryClient, accessScope, registration]);

  const begin = useCallback((): OrderMutationStart => {
    if (
      !canSend ||
      mountedRegistration.current !== registration ||
      activeAccessScopeByClient.get(queryClient) !== accessScope
    ) {
      throw createNoReadAccessError();
    }
    return { accessScope, detailQueryKey, historyQueryKey, registration };
  }, [canSend, queryClient, accessScope, detailQueryKey, historyQueryKey, registration]);

  const finish = useCallback(
    (start: OrderMutationStart | undefined, refreshHistory = false) => {
      if (
        !start ||
        mountedRegistration.current !== start.registration ||
        activeAccessScopeByClient.get(queryClient) !== start.accessScope
      ) {
        return undefined;
      }
      const detail = queryClient.invalidateQueries({ queryKey: start.detailQueryKey });
      if (!refreshHistory) return detail;
      return Promise.all([
        detail,
        queryClient.invalidateQueries({ queryKey: start.historyQueryKey }),
      ]).then(() => undefined);
    },
    [queryClient]
  );

  return { begin, finish };
}
