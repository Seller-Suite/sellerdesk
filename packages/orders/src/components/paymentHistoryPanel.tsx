import { getPaymentHistory, useApiClient, type ApiError } from '@repo/api-client';
import { Box, Button, Text } from '@repo/ui';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect } from 'react';

import type { OrderTarget } from '../api/orderRequests';
import {
  PAYMENT_METHOD_LABELS,
  PAYMENT_HISTORY_PAGE_SIZE,
  PAYMENT_HISTORY_STRINGS,
} from '../constants';
import { paymentHistoryQueryKey } from '../hooks/orderQueryKeys';
import { useDirectoryOrderRefusal, useOrderDirectoryOpening } from '../hooks/ledgerRecovery';
import {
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
};

/** Lazily reads actual recorded payments/refunds with scoped, short-lived pagination; never infers entries from totals. */
export function PaymentHistoryPanel({ target, onAccessLost }: Props) {
  const client = useApiClient();
  const opening = useOrderDirectoryOpening();
  const isCurrent = () => opening?.isCurrent() ?? true;
  const mayRead = canReadOrders(target.permissions) && isOrderTargetComplete(target);
  const scopedRefusal = useDirectoryOrderRefusal(target, opening);
  const query = useInfiniteQuery({
    queryKey: paymentHistoryQueryKey(target),
    queryFn: async ({ pageParam, signal }) => {
      if (!isCurrent()) throw new Error('Payment history opening retired.');
      try {
        const page = await getPaymentHistory(
          client,
          { workspaceId: target.workspaceId, orderId: target.orderId },
          { limit: PAYMENT_HISTORY_PAGE_SIZE, cursor: pageParam ?? undefined },
          { signal }
        );
        if (!isCurrent()) throw new Error('Payment history opening retired.');
        return page;
      } catch (error) {
        if (opening && isAccessLostError(error)) opening.reportRefusal(target, error);
        throw error;
      }
    },
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled: mayRead && isCurrent() && !scopedRefusal,
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });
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
          if (isCurrent()) void query.refetch();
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
            if (isCurrent()) void query.fetchNextPage({ cancelRefetch: false });
          }}
          size="sm"
          variant="secondary"
        />
      ) : null}
    </Box>
  );
}
