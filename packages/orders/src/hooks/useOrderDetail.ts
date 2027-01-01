import type { ApiError } from '@repo/api-client';
import { getOrderDetail, useApiClient } from '@repo/api-client';
import type { InvoiceDraftOrder } from '@repo/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';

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

/** Exact settled cache opening; a refetch (even with identical data) invalidates it before a render. */
export type OrderDetailReadProof = {
  isCurrent: () => boolean;
  subscribe: (notify: () => void) => () => void;
  /** Refuses a draft for a different order revision or a changed ledger snapshot. */
  matchesDraft: (draft: InvoiceDraftOrder) => boolean;
};

/** What the order detail read hands to the screen; the order is absent whenever access is lost or not yet confirmed. */
export type OrderDetailRead = {
  data: OrderDetailView | undefined;
  error: unknown;
  isError: boolean;
  /** True once the server refused the read with 401, 403 or 404, or the member may not read orders at all. */
  isAccessLost: boolean;
  /** Available only for the exact successful, idle and unrefused order detail cache state. */
  settledProof: OrderDetailReadProof | null;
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

  const cacheState = queryClient.getQueryState(orderDetailQueryKey(target));
  const settled = Boolean(
    !lostError &&
    query.isSuccess &&
    query.fetchStatus === 'idle' &&
    cacheState?.status === 'success' &&
    cacheState.fetchStatus === 'idle' &&
    cacheState.data === query.data
  );
  const settledProof = useMemo<OrderDetailReadProof | null>(() => {
    if (!settled || !cacheState) return null;
    const key = orderDetailQueryKey(target);
    const order = query.data;
    if (!order) return null;
    const isCurrent = () => queryClient.getQueryState(key) === cacheState;
    return {
      isCurrent,
      subscribe: (notify) => queryClient.getQueryCache().subscribe(notify),
      matchesDraft: (draft) =>
        isCurrent() &&
        draft.id === order.id &&
        draft.version === order.version &&
        draft.orderNumber === order.orderNumber &&
        draft.currency === order.currency &&
        draft.status === order.status &&
        draft.paymentStatus === order.paymentStatus &&
        draft.payment.paidMinor === order.payment.paidMinor &&
        draft.payment.refundedMinor === order.payment.refundedMinor &&
        draft.payment.netPaidMinor === order.payment.netPaidMinor &&
        draft.payment.remainingMinor === order.payment.remainingMinor &&
        draft.totals.subtotalMinor === order.totals.subtotalMinor &&
        draft.totals.discountMinor === order.totals.discountMinor &&
        draft.totals.taxMinor === order.totals.taxMinor &&
        draft.totals.shippingMinor === order.totals.shippingMinor &&
        draft.totals.totalMinor === order.totals.totalMinor,
    };
    // The scope key represents every query key field; cacheState is the exact opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryClient, scopeKey, cacheState, settled]);

  return {
    data: lostError ? undefined : query.data,
    error: lostError ?? query.error,
    isError: lostError !== null || query.isError,
    isAccessLost: lostError !== null,
    settledProof,
    refetch: reload,
  };
}
