import { Box, Button, Text } from '@repo/ui';

import { ORDER_DETAIL_STRINGS } from '../constants';
import type { OrderDetailView } from '../types';
import { formatOrderDate } from '../utils';

import { OrderBadges } from './orderBadges';

export type OrderHeaderProps = {
  order: OrderDetailView;
  onBack?: () => void;
};

/** The order number, when it was placed, the four state badges, and a way back to the list when the screen has one. */
export function OrderHeader({ order, onBack }: OrderHeaderProps) {
  return (
    <Box className="gap-3" testID="order-header">
      {onBack ? (
        <Box className="flex-row">
          <Button
            label={ORDER_DETAIL_STRINGS.backLabel}
            onPress={onBack}
            size="sm"
            variant="ghost"
          />
        </Box>
      ) : null}
      <Box className="gap-1">
        <Text accessibilityRole="header" variant="heading">
          {`Order ${order.orderNumber}`}
        </Text>
        <Text className="text-muted-foreground" variant="caption">
          {`Placed ${formatOrderDate(order.createdAt)}`}
        </Text>
      </Box>
      <OrderBadges
        fulfilmentStatus={order.fulfilmentStatus}
        paymentStatus={order.paymentStatus}
        returnStatus={order.returnStatus}
        status={order.status}
      />
    </Box>
  );
}
