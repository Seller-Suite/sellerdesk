import { ApiError, getOrderDetail, useApiClient } from '@repo/api-client';
import type { InvoiceDraftOrder } from '@repo/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';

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
import { useDirectoryOrderRefusal, useOrderDirectoryOpening } from './ledgerRecovery';

const alwaysCurrent = () => true;
const noSubscription = () => () => undefined;
const noUnresolved = () => null;

/** Exact settled cache opening; a refetch (even identical data) or retired directory lease invalidates it before render. */
export type OrderDetailReadProof = {
  isCurrent: () => boolean;
  subscribe: (notify: () => void) => () => void;
  matchesDraft: (draft: InvoiceDraftOrder) => boolean;
};

/** What the order detail read hands to the screen; the order is absent whenever access is lost or not yet confirmed. */
export type OrderDetailRead = {
  data: OrderDetailView | undefined;
  error: unknown;
  isError: boolean;
  /** True once the server refused the read with 401, 403 or 404, or the member may not read orders at all. */
  isAccessLost: boolean;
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
  const opening = useOrderDirectoryOpening();
  const isCurrent = opening?.isCurrent ?? alwaysCurrent;
  const { workspaceId, orderId } = target;
  const scopeKey = buildOrderScopeKey(target);
  const mayRead = isOrderTargetComplete(target) && canReadOrders(target.permissions);
  const [accessLoss, setAccessLoss] = useState<AccessLoss | null>(null);
  const scopedRefusal = useDirectoryOrderRefusal(target, opening);
  const recovery = opening?.recovery;
  const unresolvedLedger = useSyncExternalStore(
    recovery?.subscribe ?? noSubscription,
    recovery ? () => recovery.unresolved(target) : noUnresolved,
    noUnresolved
  );
  const latchedLoss =
    scopedRefusal ?? (accessLoss?.scopeKey === scopeKey ? accessLoss.error : null);
  useOrderMutationGuard(target);

  const query = useQuery({
    queryKey: orderDetailQueryKey(target),
    queryFn: async ({ signal }) => {
      if (!isCurrent()) throw new Error('Order detail opening retired.');
      try {
        const detail = await getOrderDetail(
          client,
          { workspaceId, orderId },
          { signal, ...(opening ? { isCurrent } : {}) }
        );
        if (!isCurrent()) throw new Error('Order detail opening retired.');
        return detail;
      } catch (error) {
        if (opening && isAccessLostError(error)) opening.reportRefusal(target, error);
        throw error;
      }
    },
    enabled: mayRead && isCurrent() && latchedLoss === null && !historyRefusal,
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
    if (lostError || !isCurrent()) return;
    void refetch();
  }, [lostError, refetch, isCurrent]);

  const cacheState = queryClient.getQueryState(orderDetailQueryKey(target));
  const subscribeOpening = opening?.subscribe;
  const settled = Boolean(
    !lostError &&
    isCurrent() &&
    (!recovery || recovery.refusal(target) === null) &&
    unresolvedLedger === null &&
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
    const cache = queryClient.getQueryCache();
    const cacheQuery = cache.find({ queryKey: key, exact: true });
    if (!order || !cacheQuery) return null;
    let retired = false;
    const proofCurrent = () => {
      if (retired) return false;
      const current =
        isCurrent() &&
        (!recovery ||
          (recovery.refusal(target) === null && recovery.unresolved(target) === null)) &&
        queryClient.getQueryState(key) === cacheState;
      if (!current) retired = true;
      return current;
    };
    return {
      isCurrent: proofCurrent,
      subscribe(notify) {
        const observe = () => {
          proofCurrent();
          notify();
        };
        // Unrelated query creation or observer attachment can occur during render;
        // only the exact settled detail's state changes can invalidate this snapshot.
        const stopCache = cache.subscribe((event) => {
          if (event.query === cacheQuery && (event.type === 'updated' || event.type === 'removed'))
            observe();
        });
        const stopRegistry = recovery?.subscribe(observe);
        const stopLease = subscribeOpening?.(observe);
        return () => {
          stopCache();
          stopRegistry?.();
          stopLease?.();
        };
      },
      matchesDraft: (draft) =>
        proofCurrent() &&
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
  }, [queryClient, scopeKey, cacheState, settled, isCurrent, recovery, subscribeOpening]);

  const identityMismatch =
    query.error instanceof ApiError && query.error.code === 'response_order_mismatch';
  return {
    data: lostError || identityMismatch || !isCurrent() ? undefined : query.data,
    error: lostError ?? query.error,
    isError: lostError !== null || query.isError,
    isAccessLost: lostError !== null,
    settledProof,
    refetch: reload,
  };
}
