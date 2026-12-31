import { Button, Text } from '@repo/ui';
import { useEffect, useRef } from 'react';
import { View } from 'react-native';

import { CUSTOMER_MESSAGES, NOT_PROVIDED } from './constants';
import { CustomerFailureNotice } from './customerNotice';
import type { CustomerDetail, CustomerFailureKind } from './types';
import {
  focusCustomerTarget,
  formatChannel,
  formatCustomerDate,
  formatCustomerLabel,
  formatCustomerMoney,
  formatPhoneLast4,
} from './utils';

/** One labelled profile field with an explicit not-provided state for missing optional data. */
function Field({ label, value }: { label: string; value: string | null }) {
  return (
    <View accessible accessibilityLabel={`${label}: ${value ?? NOT_PROVIDED}`} className="gap-0.5">
      <Text variant="caption" className="text-muted-foreground">
        {label}
      </Text>
      <Text>{value ?? NOT_PROVIDED}</Text>
    </View>
  );
}

type Props = {
  pending: boolean;
  failure: CustomerFailureKind | null;
  customer: CustomerDetail | undefined;
  /** True when this profile replaced the list, so focus must move here instead of being lost with the list. */
  focusOnOpen: boolean;
  onRetry: () => void;
  onBack: () => void;
};

/** Read-only customer profile with loading, failure and refusal states and a clear way back to the list. */
export function CustomerDetailPanel({
  pending,
  failure,
  customer,
  focusOnOpen,
  onRetry,
  onBack,
}: Props) {
  const backRef = useRef<View>(null);

  // Moves focus to the first control of the profile when it replaces the list, which unmounts the focused row.
  useEffect(() => {
    if (focusOnOpen) focusCustomerTarget(backRef.current, CUSTOMER_MESSAGES.profileOpened);
  }, [focusOnOpen]);

  return (
    <View className="gap-3">
      <Button ref={backRef} label="Back to customers" variant="secondary" onPress={onBack} />
      {failure ? (
        <CustomerFailureNotice
          kind={failure}
          failedMessage={CUSTOMER_MESSAGES.detailFailed}
          onRetry={onRetry}
        />
      ) : pending || !customer ? (
        <Text accessibilityRole="progressbar" accessibilityLiveRegion="polite">
          {CUSTOMER_MESSAGES.loadingProfile}
        </Text>
      ) : (
        <View className="gap-3 rounded-lg border border-border bg-card p-4">
          <Text accessibilityRole="header" variant="title" numberOfLines={2}>
            {customer.displayName}
          </Text>
          <Field label="Phone" value={formatPhoneLast4(customer.phoneLast4)} />
          <Field
            label="Channels"
            value={
              customer.channels.length ? customer.channels.map(formatChannel).join(', ') : null
            }
          />
          <Field label="Customer since" value={formatCustomerDate(customer.customerSince)} />
          <Field label="Tags" value={customer.tags.length ? customer.tags.join(', ') : null} />
          {customer.orders === null ? (
            <Text className="text-muted-foreground">{CUSTOMER_MESSAGES.ordersHidden}</Text>
          ) : (
            <CustomerOrderSummary orders={customer.orders} />
          )}
        </View>
      )}
    </View>
  );
}

/** Order totals and the latest orders; shown only when the server included order data. */
function CustomerOrderSummary({ orders }: { orders: NonNullable<CustomerDetail['orders']> }) {
  return (
    <>
      <Field label="Total orders" value={String(orders.totalOrders)} />
      <Field
        label="Total spent"
        value={formatCustomerMoney(orders.currency, orders.totalSpentMinor)}
      />
      <Text accessibilityRole="header" variant="label">
        Recent orders
      </Text>
      {orders.recent.length === 0 ? (
        <Text className="text-muted-foreground">No orders yet.</Text>
      ) : (
        orders.recent.map((order) => (
          <View
            key={order.orderId}
            accessible
            accessibilityLabel={`Order ${order.orderNumber}, ${formatCustomerLabel(order.status)}, ${formatCustomerDate(order.placedAt)}, ${formatCustomerMoney(order.currency, order.totalMinor)}`}
            className="flex-row flex-wrap justify-between gap-2"
          >
            <Text>{order.orderNumber}</Text>
            <Text className="text-muted-foreground">
              {formatCustomerLabel(order.status)} · {formatCustomerDate(order.placedAt)} ·{' '}
              {formatCustomerMoney(order.currency, order.totalMinor)}
            </Text>
          </View>
        ))
      )}
    </>
  );
}
