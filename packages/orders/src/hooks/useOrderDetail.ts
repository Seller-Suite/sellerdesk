import type { ApiError } from '@repo/api-client';
import { getOrderDetail, useApiClient } from '@repo/api-client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';

import type { OrderTarget } from '../api/orderRequests';
import type { OrderDetailView } from '../types';
import {
  buildOrderScopeKey,
  canReadOrders,
  createNoReadAccessError,
  isAccessLostError,
  isOrderTargetComplete,
} from '../utils';

import {
  orderDetailQueryKey,
  removeCachesAfterAccessLoss,
  removeOrderDetailsOutsideScope,
} from './orderQueryKeys';
import { useOrderMutationGuard } from './orderScope';

/** What the order detail read hands to the screen; the order is absent whenever access is lost or not yet confirmed. */
export type OrderDetailRead = {
  data: OrderDetailView | undefined;
  error: unknown;
  isError: boolean;
  /** True once the server refused the read with 401, 403 or 404, or the member may not read orders at all. */
  isAccessLost: boolean;
  refetch: () => void;
};

/** The refusal that ended access to one order screen, remembered with the scope it belongs to. */
type AccessLoss = { scopeKey: string; error: ApiError };

/**
 * Loads one order with its payment summary, fail closed. The key holds the user, workspace, role and order; an
 * incomplete target or a member without orders.read sends nothing and shows a refusal; a 401, 403 or 404 hides the
 * order at once, removes the matching caches and stops further reads, so cached data and its actions never outlive access.
 * Answers cached under another user, workspace or role are removed whenever the scope changes.
 */
export function useOrderDetail(target: OrderTarget, historyRefusal?: ApiError): OrderDetailRead {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const { workspaceId, orderId } = target;
  const scopeKey = buildOrderScopeKey(target);
  const mayRead = isOrderTargetComplete(target) && canReadOrders(target.permissions);
  const [accessLoss, setAccessLoss] = useState<AccessLoss | null>(null);
  const latchedLoss = accessLoss?.scopeKey === scopeKey ? accessLoss.error : null;
  useOrderMutationGuard(target);

  const query = useQuery({
    queryKey: orderDetailQueryKey(target),
    queryFn: ({ signal }) => getOrderDetail(client, { workspaceId, orderId }, { signal }),
    enabled: mayRead && latchedLoss === null && !historyRefusal,
  });
  const refusedRead = historyRefusal ?? (isAccessLostError(query.error) ? query.error : null);
  const lostError = !mayRead ? createNoReadAccessError() : (latchedLoss ?? refusedRead);

  // Drops answers cached under any other user, workspace or role as soon as the scope changes.
  useEffect(() => {
    void removeOrderDetailsOutsideScope(queryClient, target);
    // The scope key stands for every part of the target that matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryClient, scopeKey]);

  // A refused read is latched in the same render that sees it, so the removed query is never fetched again.
  if (refusedRead && !latchedLoss) {
    setAccessLoss({ scopeKey, error: refusedRead });
  }

  // Once a refusal is latched, removes what it covers: the whole session, the workspace or just this order.
  useEffect(() => {
    if (!latchedLoss) return;
    void removeCachesAfterAccessLoss(queryClient, target, latchedLoss.status);
    // The scope key stands for every part of the target that matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryClient, latchedLoss, scopeKey]);

  const { refetch } = query;
  const reload = useCallback(() => {
    if (lostError) return;
    void refetch();
  }, [lostError, refetch]);

  return {
    data: lostError ? undefined : query.data,
    error: lostError ?? query.error,
    isError: lostError !== null || query.isError,
    isAccessLost: lostError !== null,
    refetch: reload,
  };
}
