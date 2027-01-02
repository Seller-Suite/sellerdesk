import { readInboxLinkedCustomer, useApiClient } from '@repo/api-client';
import { Button, Text, SkeletonRow } from '@repo/ui';
import type { InboxLinkedCustomerResponse } from '@repo/contracts';
import { useRouter } from 'expo-router';
import { useLayoutEffect, useRef, useState } from 'react';
import { ScrollView, View } from 'react-native';

import type { InboxScope } from '../received/types';
import { isRefusalError, useInboxVisit } from '../received/visit';

type Props = {
  scope: InboxScope;
  conversationId: string;
  customerId: string | undefined;
  isCurrent: () => boolean;
  signal: AbortSignal;
  onClose: () => void;
  wide: boolean;
};

type ReadState =
  | { loading: true }
  | {
      loading: false;
      value: InboxLinkedCustomerResponse;
      owner: () => boolean;
      live: () => boolean;
    }
  | { loading: false; error: true; owner: () => boolean; live: () => boolean };

/** Private panel answer belongs only to one mounted panel lease, never the global conversation cache. */
export function LinkedCustomerPanel({
  scope,
  conversationId,
  customerId,
  isCurrent,
  signal,
  onClose,
  wide,
}: Props) {
  const client = useApiClient();
  const visit = useInboxVisit();
  const router = useRouter();
  const [attempt, setAttempt] = useState(0);
  const [read, setRead] = useState<ReadState>({ loading: true });
  const active = useRef<object | null>(null);
  const canReadOrders = scope.permissionFingerprint?.split(',').includes('orders.read') === true;
  const sessionId = scope.sessionId;

  useLayoutEffect(() => {
    if (!customerId || !sessionId || signal.aborted) return;
    const token = {};
    active.current = token;
    const controller = new AbortController();
    const stop = () => controller.abort();
    signal.addEventListener('abort', stop, { once: true });
    const live = () =>
      active.current === token &&
      !controller.signal.aborted &&
      !signal.aborted &&
      visit.isOpen() &&
      isCurrent();
    void Promise.resolve().then(() => {
      if (!live()) return;
      return readInboxLinkedCustomer(
        {
          client,
          workspaceId: scope.workspaceId,
          userId: scope.userId,
          memberId: scope.memberId,
          sessionId,
          conversationId,
          customerId,
          canReadOrders,
          isCurrent: live,
        },
        controller.signal
      ).then(
        (value) => {
          if (live()) setRead({ loading: false, value, owner: isCurrent, live });
        },
        (error: unknown) => {
          if (isRefusalError(error)) visit.latchDenied();
          if (live()) setRead({ loading: false, error: true, owner: isCurrent, live });
        }
      );
    });
    return () => {
      if (active.current === token) active.current = null;
      controller.abort();
      signal.removeEventListener('abort', stop);
    };
  }, [
    attempt,
    client,
    scope.workspaceId,
    scope.userId,
    scope.memberId,
    sessionId,
    conversationId,
    customerId,
    canReadOrders,
    visit,
    signal,
    isCurrent,
  ]);

  const customer =
    !read.loading && 'value' in read && read.owner === isCurrent && !signal.aborted && isCurrent()
      ? read.value.customer
      : undefined;
  const money = (amount: number) =>
    new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(amount / 100);
  const date = (value: string) =>
    new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: scope.timezone }).format(
      new Date(value)
    );

  return (
    <View
      className={wide ? 'min-h-0 w-72 border-l border-border bg-card' : 'min-h-0 flex-1 bg-card'}
      testID="linked-customer-panel"
    >
      <View className="flex-row items-center justify-between border-b border-border p-3">
        <Text accessibilityRole="header" variant="title">
          Customer details
        </Text>
        {!wide ? (
          <Button label="Back to conversation" size="sm" onPress={onClose} variant="secondary" />
        ) : null}
      </View>
      <ScrollView contentContainerClassName="gap-3 p-3">
        {!customerId ? (
          <Text>No customer is linked to this conversation.</Text>
        ) : customer ? (
          <>
            <Text accessibilityRole="header" variant="title">
              {customer.displayName}
            </Text>
            {customer.phoneLast4 ? <Text>Phone ending {customer.phoneLast4}</Text> : null}
            <Text>Customer since {date(customer.customerSince)}</Text>
            {customer.channels.length ? (
              <Text>Channels: {customer.channels.join(', ')}</Text>
            ) : null}
            {customer.tags.length ? (
              <Text>Tags: {customer.tags.join(', ')}</Text>
            ) : (
              <Text>No tags</Text>
            )}
            {customer.orders && canReadOrders ? (
              <>
                <Text>Total orders: {customer.orders.totalOrders}</Text>
                <Text>Non-cancelled order value: {money(customer.orders.totalSpentMinor)}</Text>
                <Text accessibilityRole="header" variant="title">
                  Recent orders
                </Text>
                {customer.orders.recent.length === 0 ? (
                  <Text>No recent orders</Text>
                ) : (
                  customer.orders.recent.slice(0, 3).map((order) => (
                    <View key={order.orderId} className="gap-1 border-b border-border pb-2">
                      <Button
                        label={order.orderNumber}
                        variant="secondary"
                        onPress={() => {
                          if (
                            !signal.aborted &&
                            !read.loading &&
                            read.live() &&
                            isCurrent() &&
                            visit.isOpen() &&
                            canReadOrders &&
                            customer.customerId === customerId &&
                            customer.orders?.recent.some((item) => item.orderId === order.orderId)
                          )
                            router.push({
                              pathname: '/orders/[orderId]',
                              params: { orderId: order.orderId },
                            });
                        }}
                      />
                      <Text>
                        {order.status} · {date(order.placedAt)} · {money(order.totalMinor)}
                      </Text>
                    </View>
                  ))
                )}
              </>
            ) : null}
          </>
        ) : !read.loading && 'error' in read && read.owner === isCurrent ? (
          <>
            <Text accessibilityRole="alert">Customer details are unavailable.</Text>
            <Button
              label="Retry customer details"
              onPress={() => {
                if (!signal.aborted && !read.loading && read.live() && isCurrent()) {
                  active.current = null;
                  setRead({ loading: true });
                  setAttempt((n) => n + 1);
                }
              }}
            />
          </>
        ) : (
          <SkeletonRow />
        )}
      </ScrollView>
    </View>
  );
}
