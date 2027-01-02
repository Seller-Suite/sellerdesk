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
import {
  RegisteredLedgerEntryForm,
  RegisteredLedgerStatus,
  type RegisteredLedger,
} from './registeredLedgerEntryForm';
import { PaymentHistoryPanel } from './paymentHistoryPanel';
import { SectionCard } from './sectionCard';

export type PaymentCardProps = {
  order: OrderDetailView;
  target: OrderTarget;
  permissions: readonly Permission[];
  onHistoryAccessLost?: (error: ApiError) => void;
  /** Explicit staged-only injection. Omitted by every production host. */
  registeredLedger?: RegisteredLedger | null;
};

// A replacement controller may represent another root, actor or opening. Never retain its draft.
const registeredLedgerKeys = new WeakMap<RegisteredLedger, number>();
let nextRegisteredLedgerKey = 0;
function ledgerKey(ledger: RegisteredLedger, orderId: string) {
  let key = registeredLedgerKeys.get(ledger);
  if (key === undefined) {
    key = ++nextRegisteredLedgerKey;
    registeredLedgerKeys.set(ledger, key);
  }
  return `${key}:${orderId}`;
}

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
export function PaymentCard({
  order,
  target,
  permissions,
  onHistoryAccessLost,
  registeredLedger: injectedLedger,
}: PaymentCardProps) {
  const registeredLedger =
    injectedLedger &&
    (injectedLedger.orderId !== target.orderId ||
      order.id !== target.orderId ||
      injectedLedger.userId !== target.userId ||
      injectedLedger.workspaceId !== target.workspaceId)
      ? null
      : injectedLedger;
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
      {registeredLedger === null ? (
        <Text accessibilityRole="alert">Payment recovery is unavailable in this opening.</Text>
      ) : registeredLedger ? (
        <RegisteredLedgerStatus ledger={registeredLedger} orderId={target.orderId} />
      ) : null}
      {registeredLedger ? (
        <RegisteredLedgerEntryForm
          key={ledgerKey(registeredLedger, target.orderId) + ':payment'}
          ledger={registeredLedger}
          available={paymentAccess.available}
          kind="payment"
          limitMinor={payment.remainingMinor}
          permitted={paymentAccess.permitted}
          target={target}
          unavailableReason={paymentUnavailableReason(order)}
        />
      ) : registeredLedger === undefined ? (
        <LedgerEntryForm
          available={paymentAccess.available}
          kind="payment"
          limitMinor={payment.remainingMinor}
          permitted={paymentAccess.permitted}
          target={target}
          unavailableReason={paymentUnavailableReason(order)}
        />
      ) : null}
      {registeredLedger ? (
        <RegisteredLedgerEntryForm
          key={ledgerKey(registeredLedger, target.orderId) + ':refund'}
          ledger={registeredLedger}
          available={refundAccess.available}
          kind="refund"
          limitMinor={payment.netPaidMinor}
          permitted={refundAccess.permitted}
          target={target}
          unavailableReason={LEDGER_FORM_STRINGS.refund.empty}
        />
      ) : registeredLedger === undefined ? (
        <LedgerEntryForm
          available={refundAccess.available}
          kind="refund"
          limitMinor={payment.netPaidMinor}
          permitted={refundAccess.permitted}
          target={target}
          unavailableReason={LEDGER_FORM_STRINGS.refund.empty}
        />
      ) : null}
    </SectionCard>
  );
}
