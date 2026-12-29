import { Box, Text } from '@repo/ui';
import type {
  OrderPaymentStatus,
  OrderStatus,
  OrderFulfilmentStatus,
  OrderReturnStatus,
} from '@repo/contracts';

import {
  FULFILMENT_STATUS_LABELS,
  ORDER_STATUS_LABELS,
  PAYMENT_STATUS_LABELS,
  RETURN_STATUS_LABELS,
  STATE_BADGE_TEXT_CLASSES,
  STATE_BADGE_TONE_CLASSES,
} from '../constants';

export type OrderBadgesProps = {
  status: OrderStatus;
  paymentStatus: OrderPaymentStatus;
  fulfilmentStatus: OrderFulfilmentStatus;
  returnStatus: OrderReturnStatus;
};

type StateBadgeTone = keyof typeof STATE_BADGE_TONE_CLASSES;

/** A labelled state pill; the accessible label names the state so a screen reader says which one it is. */
function StateBadge({
  accessibilityLabel,
  label,
  testID,
  tone = 'neutral',
}: {
  accessibilityLabel: string;
  label: string;
  testID: string;
  tone?: StateBadgeTone;
}) {
  return (
    <Box
      accessibilityLabel={accessibilityLabel}
      accessible
      className={`h-6 items-center justify-center rounded-full px-2 ${STATE_BADGE_TONE_CLASSES[tone]}`}
      testID={testID}
    >
      <Text className={STATE_BADGE_TEXT_CLASSES[tone]} variant="label">
        {label}
      </Text>
    </Box>
  );
}

/** The four independent states of an order as badges; the order status is the primary one. */
export function OrderBadges({
  status,
  paymentStatus,
  fulfilmentStatus,
  returnStatus,
}: OrderBadgesProps) {
  return (
    <Box className="flex-row flex-wrap gap-2">
      <StateBadge
        accessibilityLabel={`Order status: ${ORDER_STATUS_LABELS[status]}`}
        label={ORDER_STATUS_LABELS[status]}
        testID="badge-status"
        tone="primary"
      />
      <StateBadge
        accessibilityLabel={`Payment: ${PAYMENT_STATUS_LABELS[paymentStatus]}`}
        label={PAYMENT_STATUS_LABELS[paymentStatus]}
        testID="badge-payment"
      />
      <StateBadge
        accessibilityLabel={`Fulfilment: ${FULFILMENT_STATUS_LABELS[fulfilmentStatus]}`}
        label={FULFILMENT_STATUS_LABELS[fulfilmentStatus]}
        testID="badge-fulfilment"
      />
      <StateBadge
        accessibilityLabel={`Return: ${RETURN_STATUS_LABELS[returnStatus]}`}
        label={RETURN_STATUS_LABELS[returnStatus]}
        testID="badge-return"
      />
    </Box>
  );
}
