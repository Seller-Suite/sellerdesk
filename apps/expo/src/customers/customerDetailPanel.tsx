import { Button, Text } from '@repo/ui';
import { useCallback, useEffect, useRef } from 'react';
import { Pressable, View } from 'react-native';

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
  /** The integrated read-only tag page replaces the legacy summary on verified web surfaces. */
  showTags?: boolean;
  /** True when this profile replaced the list, so focus must move here instead of being lost with the list. */
  focusOnOpen: boolean;
  onRetry: () => void;
  onBack: () => void;
  /** Opens one of this profile's recent orders; absent when the order route cannot be opened from here. */
  onOpenOrder?: (orderId: string) => void;
  /** The order whose detail was just closed; the panel focuses its row once, then reports it through the callback. */
  returnFocusOrderId?: string | null;
  onOrderFocusReturned?: () => void;
  canReturnOrderFocus?: () => boolean;
};

/** Read-only customer profile with loading, failure and refusal states and a clear way back to the list. */
export function CustomerDetailPanel({
  pending,
  failure,
  customer,
  showTags = true,
  focusOnOpen,
  onRetry,
  onBack,
  onOpenOrder,
  returnFocusOrderId = null,
  onOrderFocusReturned,
  canReturnOrderFocus,
}: Props) {
  const backRef = useRef<View>(null);
  const orderRowRefs = useRef(new Map<string, unknown>());

  /** Remembers the mounted row for an order (or forgets it on unmount) so focus can return to it. */
  const registerOrderRow = useCallback((orderId: string, node: unknown) => {
    if (node) orderRowRefs.current.set(orderId, node);
    else orderRowRefs.current.delete(orderId);
  }, []);

  // Moves focus to the first control of the profile when it replaces the list, which unmounts the focused row.
  useEffect(() => {
    if (focusOnOpen) focusCustomerTarget(backRef.current, CUSTOMER_MESSAGES.profileOpened);
  }, [focusOnOpen]);

  // Returns focus to the order row that opened the order detail, or to the first profile control when it is gone.
  useEffect(() => {
    if (returnFocusOrderId === null || !(canReturnOrderFocus?.() ?? true)) return;
    focusCustomerTarget(
      orderRowRefs.current.get(returnFocusOrderId) ?? backRef.current,
      CUSTOMER_MESSAGES.profileOpened
    );
    onOrderFocusReturned?.();
  }, [returnFocusOrderId, onOrderFocusReturned, canReturnOrderFocus]);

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
          {showTags ? (
            <Field label="Tags" value={customer.tags.length ? customer.tags.join(', ') : null} />
          ) : null}
          {customer.orders === null ? (
            <Text className="text-muted-foreground">{CUSTOMER_MESSAGES.ordersHidden}</Text>
          ) : (
            <CustomerOrderSummary
              orders={customer.orders}
              registerRow={registerOrderRow}
              onOpenOrder={onOpenOrder}
            />
          )}
        </View>
      )}
    </View>
  );
}

/** Order totals and the latest orders; shown only when the server included order data. */
function CustomerOrderSummary({
  orders,
  registerRow,
  onOpenOrder,
}: {
  orders: NonNullable<CustomerDetail['orders']>;
  registerRow: (orderId: string, node: unknown) => void;
  onOpenOrder?: (orderId: string) => void;
}) {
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
        orders.recent.map((order) => {
          const summary = `${order.orderNumber}, ${formatCustomerLabel(order.status)}, ${formatCustomerDate(order.placedAt)}, ${formatCustomerMoney(order.currency, order.totalMinor)}`;
          const details = (
            <>
              <Text>{order.orderNumber}</Text>
              <Text className="text-muted-foreground">
                {formatCustomerLabel(order.status)} · {formatCustomerDate(order.placedAt)} ·{' '}
                {formatCustomerMoney(order.currency, order.totalMinor)}
              </Text>
            </>
          );
          return onOpenOrder ? (
            <Pressable
              key={order.orderId}
              ref={(node) => registerRow(order.orderId, node)}
              accessibilityRole="link"
              accessibilityLabel={`Open order ${summary}`}
              className="min-h-12 flex-row flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-3 py-2"
              onPress={() => onOpenOrder(order.orderId)}
            >
              {details}
            </Pressable>
          ) : (
            <View
              key={order.orderId}
              accessible
              accessibilityLabel={`Order ${summary}`}
              className="flex-row flex-wrap justify-between gap-2"
            >
              {details}
            </View>
          );
        })
      )}
    </>
  );
}
