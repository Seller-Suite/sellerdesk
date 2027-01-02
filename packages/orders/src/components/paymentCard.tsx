import type { ApiError } from '@repo/api-client';
import { Box, Button, Text } from '@repo/ui';
import type { Permission } from '@repo/contracts';
import { useRef, useState } from 'react';

import type { OrderTarget } from '../api/orderRequests';
import {
  getLedgerEntryAvailability,
  isTerminalOrderStatus,
  type OrderActionSubject,
} from '../actionRules';
import { LEDGER_FORM_STRINGS, ORDER_DETAIL_STRINGS, PAYMENT_HISTORY_STRINGS } from '../constants';
import type { OrderDetailView } from '../types';
import { formatMinorAmount } from '../utils';

import { KeyValueRow } from './keyValueRow';
import { LedgerEntryForm } from './ledgerEntryForm';
import { PaymentHistoryPanel } from './paymentHistoryPanel';
import { SectionCard } from './sectionCard';

export type PaymentCardProps = {
  order: OrderDetailView;
  target: OrderTarget;
  permissions: readonly Permission[];
  onHistoryAccessLost?: (error: ApiError) => void;
};

/** Explains why a payment cannot be recorded now; the order state, not the role, decides the sentence. */
function paymentUnavailableReason(order: OrderActionSubject): string {
  return isTerminalOrderStatus(order.status)
    ? ORDER_DETAIL_STRINGS.closedOrderPayment
    : LEDGER_FORM_STRINGS.payment.empty;
}

/**
 * The money position of the order (paid, refunded, net paid and remaining, per order only) with the
 * payment and refund forms. The payment summary comes from the server; nothing here is recalculated.
 */
export function PaymentCard({ order, target, permissions, onHistoryAccessLost }: PaymentCardProps) {
  const [history, setHistory] = useState({ visible: false, generation: 0 });
  const liveHistory = useRef(history);
  const showHistory = history.visible;
  function toggleHistory() {
    // Closing retires the exact child callback and credentials before React unmounts it.
    if (liveHistory.current !== history) return;
    const next = { visible: !history.visible, generation: history.generation + 1 };
    liveHistory.current = next;
    setHistory(next);
  }
  const { payment } = order;
  const paymentAccess = getLedgerEntryAvailability(order, 'payment', permissions);
  const refundAccess = getLedgerEntryAvailability(order, 'refund', permissions);

  return (
    <SectionCard heading={ORDER_DETAIL_STRINGS.paymentHeading} testID="order-payment">
      <Box className="gap-2">
        <KeyValueRow
          label={ORDER_DETAIL_STRINGS.paidLabel}
          testID="payment-paid"
          value={formatMinorAmount(payment.paidMinor)}
        />
        <KeyValueRow
          label={ORDER_DETAIL_STRINGS.refundedLabel}
          testID="payment-refunded"
          value={formatMinorAmount(payment.refundedMinor)}
        />
        <KeyValueRow
          label={ORDER_DETAIL_STRINGS.netPaidLabel}
          testID="payment-net"
          value={formatMinorAmount(payment.netPaidMinor)}
        />
        <KeyValueRow
          emphasis
          label={ORDER_DETAIL_STRINGS.remainingLabel}
          testID="payment-remaining"
          value={formatMinorAmount(payment.remainingMinor)}
        />
      </Box>
      <Text className="text-muted-foreground" variant="caption">
        {ORDER_DETAIL_STRINGS.paymentNote}
      </Text>
      <Button
        label={showHistory ? PAYMENT_HISTORY_STRINGS.hide : PAYMENT_HISTORY_STRINGS.show}
        variant="secondary"
        size="sm"
        onPress={toggleHistory}
      />
      {showHistory ? (
        <PaymentHistoryPanel
          key={history.generation}
          target={target}
          isPanelCurrent={() => liveHistory.current === history && history.visible}
          onAccessLost={onHistoryAccessLost}
        />
      ) : null}
      <LedgerEntryForm
        available={paymentAccess.available}
        kind="payment"
        limitMinor={payment.remainingMinor}
        permitted={paymentAccess.permitted}
        target={target}
        unavailableReason={paymentUnavailableReason(order)}
      />
      <LedgerEntryForm
        available={refundAccess.available}
        kind="refund"
        limitMinor={payment.netPaidMinor}
        permitted={refundAccess.permitted}
        target={target}
        unavailableReason={LEDGER_FORM_STRINGS.refund.empty}
      />
    </SectionCard>
  );
}
