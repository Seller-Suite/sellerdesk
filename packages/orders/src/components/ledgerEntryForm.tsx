import { Box, Button, FormField, Text, TextInput } from '@repo/ui';
import { createIdempotentRequestKeys, type LedgerEntryBody } from '@repo/api-client';
import { useState } from 'react';

import type { OrderTarget } from '../api/orderRequests';
import {
  LEDGER_FIELD_NAMES,
  LEDGER_FORM_STRINGS,
  ORDER_DETAIL_STRINGS,
  PAYMENT_REFERENCE_MAX_LENGTH,
  type PaymentMethod,
} from '../constants';
import { useRecordLedgerEntry } from '../hooks/useRecordLedgerEntry';
import type { LedgerEntryKind, OrderErrorView } from '../types';
import { formatMinorAmount, parseRupeeAmount, toOrderErrorView } from '../utils';

import { OrderNotice } from './orderNotice';
import { PaymentMethodOptions } from './paymentMethodOptions';

export type LedgerEntryFormProps = {
  kind: LedgerEntryKind;
  target: OrderTarget;
  /** Most the entry may be: money still due for a payment, money received for a refund. */
  limitMinor: number;
  /** False when the order state takes no such entry; the form then explains why instead of showing inputs. */
  available: boolean;
  /** False when the signed-in role may not record this kind; the server checks it again. */
  permitted: boolean;
  /** The sentence shown in place of the form when the entry is not available. */
  unavailableReason: string;
};

/** Returns the copy that names the amount limit for this kind of entry. */
function limitMessage(kind: LedgerEntryKind, limitMinor: number): string {
  const amount = formatMinorAmount(limitMinor);
  return kind === 'payment'
    ? `This is more than the ${amount} still due on the order.`
    : `This is more than the ${amount} received that can be refunded.`;
}

/**
 * Records one payment or refund. The key for a submission is kept per exact payload, so a retry after a
 * lost response replays the first entry rather than recording a second one. Success is shown only once the
 * server has recorded it, and the amount is checked against the limit before anything is sent.
 */
export function LedgerEntryForm({
  kind,
  target,
  limitMinor,
  available,
  permitted,
  unavailableReason,
}: LedgerEntryFormProps) {
  const copy = LEDGER_FORM_STRINGS[kind];
  const mutation = useRecordLedgerEntry(kind, target);
  const [requestKeys] = useState(createIdempotentRequestKeys);
  const [amountText, setAmountText] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('upi');
  const [reference, setReference] = useState('');
  const [clientAmountError, setClientAmountError] = useState<string | null>(null);
  const [recordedMessage, setRecordedMessage] = useState<string | null>(null);

  if (!available || !permitted) {
    return (
      <Box className="gap-1 border-t border-border pt-3" testID={`ledger-${kind}-unavailable`}>
        <Text accessibilityRole="header" variant="label">
          {copy.title}
        </Text>
        <Text className="text-muted-foreground" variant="body">
          {permitted ? unavailableReason : ORDER_DETAIL_STRINGS.ledgerRoleNote}
        </Text>
      </Box>
    );
  }

  const error: OrderErrorView | null = mutation.isError ? toOrderErrorView(mutation.error) : null;
  const serverAmountError = error?.fields[LEDGER_FIELD_NAMES.amount];
  const noticeError = error ? { ...error, fields: withoutAmountField(error.fields) } : null;
  const amountError = clientAmountError ?? serverAmountError ?? undefined;

  /** Checks the typed amount, then sends the entry with the key for this payload. */
  function submit() {
    const parsed = parseRupeeAmount(amountText);
    if (!parsed.ok) {
      setClientAmountError(parsed.message);
      return;
    }
    if (parsed.minor > limitMinor) {
      setClientAmountError(limitMessage(kind, limitMinor));
      return;
    }
    setClientAmountError(null);
    setRecordedMessage(null);
    const trimmedReference = reference.trim();
    const body: LedgerEntryBody = {
      amountMinor: parsed.minor,
      method,
      ...(trimmedReference ? { reference: trimmedReference } : {}),
    };
    const payload = { kind, orderId: target.orderId, ...body };
    const idempotencyKey = requestKeys.keyFor(payload);
    mutation.mutate(
      { body, idempotencyKey },
      {
        onSuccess: () => {
          requestKeys.release(payload, idempotencyKey);
          setAmountText('');
          setReference('');
          setRecordedMessage(`${copy.title}: ${formatMinorAmount(parsed.minor)} recorded.`);
        },
      }
    );
  }

  return (
    <Box className="gap-3 border-t border-border pt-3" testID={`ledger-${kind}-form`}>
      <Text accessibilityRole="header" variant="label">
        {copy.title}
      </Text>
      {recordedMessage ? (
        <Text
          accessibilityLiveRegion="polite"
          className="text-success"
          testID={`ledger-${kind}-recorded`}
          variant="label"
        >
          {recordedMessage}
        </Text>
      ) : null}
      {noticeError ? (
        <OrderNotice
          error={noticeError}
          onRetry={isRetrySafe(noticeError) ? submit : undefined}
          testID={`ledger-${kind}-error`}
        />
      ) : null}
      <FormField
        error={amountError}
        hint={`Up to ${formatMinorAmount(limitMinor)}`}
        label="Amount (₹)"
        required
      >
        <TextInput
          accessibilityLabel="Amount in rupees"
          invalid={Boolean(amountError)}
          keyboardType="decimal-pad"
          onChangeText={(value) => {
            setAmountText(value);
            setClientAmountError(null);
          }}
          placeholder="0.00"
          testID={`ledger-${kind}-amount`}
          value={amountText}
        />
      </FormField>
      <Box className="gap-2">
        <Text variant="label">Method</Text>
        <PaymentMethodOptions onChange={setMethod} value={method} />
      </Box>
      <FormField label="Reference (optional)" hint="A UPI transaction ID or cheque number">
        <TextInput
          accessibilityLabel="Reference"
          maxLength={PAYMENT_REFERENCE_MAX_LENGTH}
          onChangeText={setReference}
          testID={`ledger-${kind}-reference`}
          value={reference}
        />
      </FormField>
      <Button
        disabled={mutation.isPending}
        label={copy.submit}
        loading={mutation.isPending}
        onPress={submit}
        testID={`ledger-${kind}-submit`}
      />
    </Box>
  );
}

/** A failed entry may be sent again with the same key only when the failure happened in transit, so the server can tell a retry. */
function isRetrySafe(error: OrderErrorView): boolean {
  return error.kind === 'network' || error.kind === 'unknown';
}

/** Drops the amount field from a server error, because the form shows that message beside the amount input. */
function withoutAmountField(fields: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(fields).filter(([field]) => field !== LEDGER_FIELD_NAMES.amount)
  );
}
