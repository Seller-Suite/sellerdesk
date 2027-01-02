import { ApiError, createScopedApiClient, getPaymentHistory, useApiClient } from '@repo/api-client';
import { Box, Button, Text } from '@repo/ui';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';

import type { OrderTarget } from '../api/orderRequests';
import {
  PAYMENT_METHOD_LABELS,
  PAYMENT_HISTORY_PAGE_SIZE,
  PAYMENT_HISTORY_STRINGS,
} from '../constants';
import { paymentHistoryQueryKey } from '../hooks/orderQueryKeys';
import { useDirectoryOrderRefusal, useOrderDirectoryOpening } from '../hooks/ledgerRecovery';
import {
  buildOrderScopeKey,
  canReadOrders,
  formatMinorAmount,
  formatOrderDate,
  isAccessLostError,
  isOrderTargetComplete,
  toOrderErrorView,
} from '../utils';
import { OrderNotice } from './orderNotice';

type Props = {
  target: OrderTarget;
  onAccessLost?: (error: ApiError) => void;
  /** The parent's exact explicit show/hide receipt, retired synchronously on Hide. */
  isPanelCurrent?: () => boolean;
};

const unavailable = () => null;
function createPanelRegistration() {
  let current: object | null = null;
  const listeners = new Set<() => void>();
  function publish(token: object | null) {
    current = token;
    listeners.forEach((notify) => notify());
  }
  return {
    getSnapshot: () => current,
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    commit(token: object) {
      publish(token);
    },
    retire(token: object) {
      if (current === token) publish(null);
    },
  };
}

/** Lazily reads actual recorded payments/refunds with scoped, short-lived pagination; never infers entries from totals. */
export function PaymentHistoryPanel({ target, onAccessLost, isPanelCurrent }: Props) {
  const client = useApiClient();
  const cache = useQueryClient();
  const opening = useOrderDirectoryOpening();
  const scopeKey = buildOrderScopeKey(target);
  const [registration] = useState(createPanelRegistration);
  const token = useSyncExternalStore(registration.subscribe, registration.getSnapshot, unavailable);
  useLayoutEffect(() => {
    const exact = {};
    registration.commit(exact);
    const queryKey = paymentHistoryQueryKey(target);
    return () => {
      registration.retire(exact);
      cache.removeQueries({ queryKey, exact: true });
    };
    // scopeKey represents the exact existing history key fields.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cache, scopeKey, registration]);
  const isCurrent = () =>
    token !== null &&
    registration.getSnapshot() === token &&
    (opening?.isCurrent() ?? true) &&
    (isPanelCurrent?.() ?? true);
  const mayRead = canReadOrders(target.permissions) && isOrderTargetComplete(target);
  const scopedRefusal = useDirectoryOrderRefusal(target, opening);
  const active = mayRead && isCurrent() && !scopedRefusal;
  // A disabled observer must not create a private order/actor cache key during teardown.
  const key = active ? paymentHistoryQueryKey(target) : ['inactive-query', 'payment-history'];
  const query = useInfiniteQuery({
    queryKey: key,
    queryFn: async ({ pageParam, signal }) => {
      const requestCurrent = () => !signal.aborted && isCurrent() && mayRead;
      if (!requestCurrent()) throw new Error('Payment history opening retired.');
      const scopedClient = createScopedApiClient(client, requestCurrent);
      if (!scopedClient) throw new Error('Payment history authority unavailable.');
      try {
        const page = await getPaymentHistory(
          scopedClient,
          { workspaceId: target.workspaceId, orderId: target.orderId },
          { limit: PAYMENT_HISTORY_PAGE_SIZE, cursor: pageParam ?? undefined },
          { signal }
        );
        if (!requestCurrent()) throw new Error('Payment history opening retired.');
        return page;
      } catch (error) {
        // A concrete refusal can still belong to the same canonical visit after Hide.
        // Do not retain a retired response's private body in the visit registry.
        if (opening && isAccessLostError(error))
          opening.reportRefusal(
            target,
            requestCurrent() ? error : new ApiError(error.status, 'unknown_error', 'Request failed')
          );
        throw error;
      }
    },
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled: active,
    ...(opening ? { networkMode: 'always' as const } : {}),
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });
  const renderedState = cache.getQueryState(key);
  const currentAction = () => {
    const state = cache.getQueryState(key);
    return (
      isCurrent() &&
      state?.fetchStatus === 'idle' &&
      state.dataUpdateCount === renderedState?.dataUpdateCount &&
      state.errorUpdateCount === renderedState?.errorUpdateCount &&
      state.data === query.data &&
      state.error === query.error
    );
  };
  const accessLoss = scopedRefusal ?? (isAccessLostError(query.error) ? query.error : null);
  useEffect(() => {
    if (accessLoss) onAccessLost?.(accessLoss);
  }, [accessLoss, onAccessLost]);

  if (!mayRead || !isCurrent() || accessLoss) return null;
  if (query.isError) {
    return (
      <OrderNotice
        error={toOrderErrorView(query.error)}
        onRetry={() => {
          if (currentAction()) void query.refetch();
        }}
        testID="payment-history-error"
      />
    );
  }

  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <Box className="gap-2" testID="payment-history">
      <Text accessibilityRole="header" variant="label">
        {PAYMENT_HISTORY_STRINGS.heading}
      </Text>
      {query.isPending ? (
        <Text className="text-muted-foreground" variant="caption">
          {PAYMENT_HISTORY_STRINGS.loading}
        </Text>
      ) : items.length === 0 ? (
        <Text className="text-muted-foreground" variant="caption">
          {PAYMENT_HISTORY_STRINGS.empty}
        </Text>
      ) : (
        items.map((item) => (
          <Box key={item.id} className="gap-1 border-b border-border py-2">
            <Box className="flex-row flex-wrap items-center justify-between gap-2">
              <Text variant="label">
                {item.kind === 'payment'
                  ? PAYMENT_HISTORY_STRINGS.payment
                  : PAYMENT_HISTORY_STRINGS.refund}{' '}
                · {PAYMENT_METHOD_LABELS[item.method]}
              </Text>
              <Text variant="label">{formatMinorAmount(item.amountMinor)}</Text>
            </Box>
            <Text className="text-muted-foreground" variant="caption">
              {formatOrderDate(item.recordedAt)} · {PAYMENT_HISTORY_STRINGS.member}{' '}
              {item.recordedByMemberId.slice(0, 8)}
            </Text>
          </Box>
        ))
      )}
      {query.hasNextPage ? (
        <Button
          label={
            query.isFetchingNextPage
              ? PAYMENT_HISTORY_STRINGS.loadingMore
              : PAYMENT_HISTORY_STRINGS.loadMore
          }
          disabled={query.isFetching}
          onPress={() => {
            if (currentAction() && query.hasNextPage)
              void query.fetchNextPage({ cancelRefetch: false });
          }}
          size="sm"
          variant="secondary"
        />
      ) : null}
    </Box>
  );
}
