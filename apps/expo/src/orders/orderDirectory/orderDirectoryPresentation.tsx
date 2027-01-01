import type { OrderListItem } from '@repo/contracts';
import { breakpoints } from '@repo/theme';
import { Pressable, Text } from '@repo/ui';
import { useLayoutEffect, useRef } from 'react';
import { useWindowDimensions, View } from 'react-native';

import { OrderStatusQuickEdit } from '../quickEdit/orderStatusQuickEdit';
import type { QuickEditIntent, QuickEditScope } from '../quickEdit/types';
import { isQuickEditTargetCurrent } from '../quickEdit/utils';
import { formatOrderMoney, formatOrderStatus } from '../utils';

import { ORDER_DIRECTORY_COLUMN_CLASSES as columns } from './constants';

/** Desktop operations layout; tablet and narrow workspace windows keep compact cards. */
export function useOrderDirectoryWide() {
  return useWindowDimensions().width >= breakpoints.xl;
}

/** Display the order timestamp in device-local time, like the existing order detail history. */
function formatCreatedAt(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Date unavailable';
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

function PaymentStatus({ status }: { status: OrderListItem['paymentStatus'] }) {
  const tones = {
    unpaid: 'bg-destructive-subtle text-destructive',
    partially_paid: 'bg-warning-subtle text-warning',
    paid: 'bg-success-subtle text-success',
    refunded: 'bg-muted text-muted-foreground',
  } as const;
  return (
    <Text
      accessibilityLabel={`Payment: ${formatOrderStatus(status)}`}
      className={`self-start rounded-full px-2 py-1 ${tones[status]}`}
      variant="label"
    >
      {formatOrderStatus(status)}
    </Text>
  );
}

/** The list contract does not include customer display names, channel or fulfillment method.
 * Columns intentionally present only the data this read authorizes, not opaque IDs or invented values.
 */
export function OrderDirectoryHeader() {
  return (
    <View
      testID="orderDirectoryTableHeader"
      className="flex-row items-center gap-3 rounded-t-lg border border-border bg-muted px-3 py-3"
    >
      <Text variant="label" className={columns.order}>
        Order
      </Text>
      <Text variant="label" className={columns.fulfilment}>
        Fulfillment status
      </Text>
      <Text variant="label" className={columns.status}>
        Status
      </Text>
      <Text variant="label" className={columns.payment}>
        Payment
      </Text>
      <Text variant="label" className={`${columns.total} text-right`}>
        Total
      </Text>
    </View>
  );
}

type Props = {
  order: OrderListItem;
  scope: QuickEditScope;
  wide: boolean;
  onOpen: (orderId: string) => void;
};

/** A list row presents only the actual order snapshot. Status and row access open the existing detail;
 * they never issue a mutation from the directory, even when the member has write permission.
 */
export function OrderDirectoryRow({ order, scope, wide, onOpen }: Props) {
  const renderToken = {};
  const live = useRef<{
    token: object;
    order: OrderListItem;
    scope: QuickEditScope;
    onOpen: Props['onOpen'];
  } | null>(null);
  useLayoutEffect(() => {
    live.current = { token: renderToken, order, scope, onOpen };
    return () => {
      if (live.current?.token === renderToken) live.current = null;
    };
  });
  function currentRow() {
    const current = live.current;
    return current?.token === renderToken && current.scope.permissions.includes('orders.read')
      ? current
      : null;
  }
  function openDetail() {
    const current = currentRow();
    if (current) current.onOpen(current.order.id);
  }
  function handleStatusIntent(intent: QuickEditIntent) {
    const current = currentRow();
    if (
      current &&
      intent.kind === 'openDetail' &&
      isQuickEditTargetCurrent(intent.target, current.scope, current.order)
    ) {
      current.onOpen(current.order.id);
    }
  }

  if (!scope.permissions.includes('orders.read')) return null;

  const status = (
    <OrderStatusQuickEdit
      allowStepIntents={false}
      row={order}
      scope={scope}
      onIntent={handleStatusIntent}
    />
  );
  const total = formatOrderMoney(order.currency, order.totalMinor);
  const remaining = formatOrderMoney(order.currency, order.payment.remainingMinor);
  const fulfilment = formatOrderStatus(order.fulfilmentStatus);
  const returns =
    order.returnStatus === 'none' ? null : (
      <Text variant="label" className="text-muted-foreground">
        Return: {formatOrderStatus(order.returnStatus)}
      </Text>
    );
  const units = `${order.unitCount} units`;

  if (wide) {
    return (
      <View
        testID={`orderDirectoryTableRow-${order.id}`}
        className="flex-row items-center gap-3 border-x border-b border-border bg-card px-3 py-2"
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Open order ${order.orderNumber}`}
          onPress={openDetail}
          className={`${columns.order} min-h-10 justify-center gap-1 active:opacity-80`}
        >
          <Text variant="title" className="text-primary">
            {order.orderNumber}
          </Text>
          <Text variant="label" className="text-muted-foreground">
            {formatCreatedAt(order.createdAt)}
          </Text>
        </Pressable>
        <View className={`${columns.fulfilment} gap-1`}>
          <Text>{fulfilment}</Text>
          <Text variant="label" className="text-muted-foreground">
            {units}
          </Text>
          {returns}
        </View>
        <View className={columns.status}>{status}</View>
        <View className={columns.payment}>
          <PaymentStatus status={order.paymentStatus} />
        </View>
        <View className={`${columns.total} items-end gap-1`}>
          <Text variant="title" className="text-right">
            {total}
          </Text>
          <Text variant="label" className="text-right text-muted-foreground">
            Remaining {remaining}
          </Text>
        </View>
      </View>
    );
  }

  return (
    <View
      testID={`orderDirectoryCard-${order.id}`}
      className="mb-2 gap-2 rounded-lg border border-border bg-card p-3"
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Open order ${order.orderNumber}`}
        onPress={openDetail}
        className="min-h-10 justify-center active:opacity-80"
      >
        <View className="flex-row flex-wrap items-center justify-between gap-2">
          <Text variant="title" className="text-primary">
            {order.orderNumber}
          </Text>
          <Text variant="title">{total}</Text>
        </View>
        <Text variant="label" className="text-muted-foreground">
          Remaining {remaining}
        </Text>
      </Pressable>
      <View className="flex-row flex-wrap items-center justify-between gap-2">
        {status}
        <PaymentStatus status={order.paymentStatus} />
      </View>
      <View className="flex-row flex-wrap items-center gap-2">
        <Text variant="label" className="text-muted-foreground">
          Fulfillment: {fulfilment} · {units}
        </Text>
        {returns}
      </View>
    </View>
  );
}
