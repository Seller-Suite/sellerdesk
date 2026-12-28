import { Button, Text } from '@repo/ui';
import { ScrollView, View } from 'react-native';

import { useOrderDetail } from './hooks';
import { formatOrderMoney, formatOrderStatus } from './utils';

/** A read-only detail snapshot; address and notes appear here, never in the list. */
export function OrderDetail({
  userId,
  workspaceId,
  orderId,
  onBack,
}: {
  userId: string;
  workspaceId: string;
  orderId: string;
  onBack: () => void;
}) {
  const query = useOrderDetail(userId, workspaceId, orderId);
  const order = query.data;
  return (
    <ScrollView contentContainerClassName="gap-4 p-4 lg:p-6 pb-24">
      <Button label="Back to orders" variant="secondary" onPress={onBack} />
      {query.isError ? (
        <View className="gap-3 rounded-lg border border-border bg-card p-4">
          <Text accessibilityRole="alert">Could not load this order.</Text>
          <Button label="Try again" onPress={() => void query.refetch()} />
        </View>
      ) : !order ? (
        <Text accessibilityRole="text">Loading order…</Text>
      ) : (
        <>
          <Text accessibilityRole="header" variant="title">
            {order.orderNumber}
          </Text>
          <Text>
            {formatOrderStatus(order.status)} · {formatOrderStatus(order.fulfilmentStatus)}
          </Text>
          <View className="gap-2 rounded-lg border border-border bg-card p-4">
            <Text variant="title">Order items</Text>
            {order.items.map((line) => (
              <View key={line.lineId} className="gap-1 border-b border-border pb-3">
                <Text numberOfLines={2}>{line.productName}</Text>
                <Text className="text-muted-foreground">
                  {line.variantLabel ?? line.sku ?? 'Product'} · Qty {line.quantity}
                </Text>
                <Text>{formatOrderMoney(order.currency, line.totalMinor)}</Text>
              </View>
            ))}
          </View>
          <View className="gap-2 rounded-lg border border-border bg-card p-4">
            <Text variant="title">Payment · {formatOrderStatus(order.paymentStatus)}</Text>
            <Text>Total: {formatOrderMoney(order.currency, order.totals.totalMinor)}</Text>
            <Text>Paid: {formatOrderMoney(order.currency, order.payment.paidMinor)}</Text>
            <Text>Refunded: {formatOrderMoney(order.currency, order.payment.refundedMinor)}</Text>
            <Text>Remaining: {formatOrderMoney(order.currency, order.payment.remainingMinor)}</Text>
          </View>
          <View className="gap-1 rounded-lg border border-border bg-card p-4">
            <Text variant="title">Shipping address</Text>
            <Text selectable>{order.shippingAddress.recipientName}</Text>
            <Text selectable>{order.shippingAddress.phone}</Text>
            <Text selectable>
              {[
                order.shippingAddress.line1,
                order.shippingAddress.line2,
                order.shippingAddress.city,
                order.shippingAddress.state,
                order.shippingAddress.postalCode,
                order.shippingAddress.country,
              ]
                .filter(Boolean)
                .join(', ')}
            </Text>
          </View>
          {order.notes ? (
            <View className="gap-1 rounded-lg border border-border bg-card p-4">
              <Text variant="title">Notes</Text>
              <Text selectable>{order.notes}</Text>
            </View>
          ) : null}
        </>
      )}
    </ScrollView>
  );
}
