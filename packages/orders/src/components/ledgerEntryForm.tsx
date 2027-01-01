import { Box, Button, FormField, Text, TextInput } from '@repo/ui';
import type { LedgerEntryBody } from '@repo/api-client';
import { useState, useSyncExternalStore } from 'react';

import type { OrderTarget } from '../api/orderRequests';
import {
  LEDGER_FIELD_NAMES,
  LEDGER_FORM_STRINGS,
  ORDER_DETAIL_STRINGS,
  PAYMENT_REFERENCE_MAX_LENGTH,
  type PaymentMethod,
} from '../constants';
import { useRecordLedgerEntry } from '../hooks/useRecordLedgerEntry';
import {
  createLedgerDraft,
  ledgerEntryMatches,
  useOrderDirectoryOpening,
} from '../hooks/ledgerRecovery';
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

const noSubscribe = () => () => undefined;
const noLock = () => null;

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
  const opening = useOrderDirectoryOpening();
  const [local] = useState(createLedgerDraft);
  const recovery = opening?.recovery.draft(target, kind) ?? local;
  const snapshot = useSyncExternalStore(
    recovery.subscribe,
    recovery.getSnapshot,
    recovery.getSnapshot
  );
  const {
    amountText,
    method,
    reference,
    clientAmountError,
    recordedMessage,
    error: storedError,
    pending,
  } = snapshot;
  const unresolved = useSyncExternalStore(
    opening?.recovery.subscribe ?? noSubscribe,
    opening ? () => opening.recovery.unresolved(target) : noLock,
    noLock
  );
  const locked = unresolved !== null;
  const otherKind = unresolved !== null && unresolved.kind !== kind;
  const requestKeys = recovery.keys;
  const isCurrent = () => opening?.isCurrent() ?? true;
  const update = (patch: Parameters<typeof recovery.update>[0]) => {
    if (isCurrent() && !recovery.getSnapshot().pending && !opening?.recovery.unresolved(target))
      recovery.update(patch);
  };

  const unresolvedNotice = locked ? (
    <Text accessibilityRole="alert" testID={`ledger-${kind}-unresolved`} variant="body">
      The previous payment or refund could not be confirmed. Retry the same entry only if available,
      or check its payment history before starting another entry.
    </Text>
  ) : null;
  const retryUnavailable =
    otherKind || (unresolved !== null && unresolved.body.amountMinor > limitMinor);
  if (!available || !permitted) {
    return (
      <Box className="gap-1 border-t border-border pt-3" testID={`ledger-${kind}-unavailable`}>
        <Text accessibilityRole="header" variant="label">
          {copy.title}
        </Text>
        <Text className="text-muted-foreground" variant="body">
          {permitted ? unavailableReason : ORDER_DETAIL_STRINGS.ledgerRoleNote}
        </Text>
        {unresolvedNotice}
      </Box>
    );
  }

  const error: OrderErrorView | null = storedError ? toOrderErrorView(storedError) : null;
  const serverAmountError = error?.fields[LEDGER_FIELD_NAMES.amount];
  const noticeError = error ? { ...error, fields: withoutAmountField(error.fields) } : null;
  const amountError = clientAmountError ?? serverAmountError ?? undefined;

  /** Checks the typed amount, then sends the entry with the key for this payload. */
  function submit() {
    if (
      !isCurrent() ||
      recovery.getSnapshot() !== snapshot ||
      snapshot.pending ||
      !available ||
      !permitted ||
      (opening && opening.recovery.unresolved(target) !== unresolved) ||
      retryUnavailable
    )
      return;
    let body: LedgerEntryBody;
    if (unresolved) {
      if (unresolved.kind !== kind) return;
      body = unresolved.body;
    } else {
      const { amountText, method, reference } = snapshot;
      const parsed = parseRupeeAmount(amountText);
      if (!parsed.ok) {
        update({ clientAmountError: parsed.message });
        return;
      }
      if (parsed.minor > limitMinor) {
        update({ clientAmountError: limitMessage(kind, limitMinor) });
        return;
      }
      const trimmedReference = reference.trim();
      body = {
        amountMinor: parsed.minor,
        method,
        ...(trimmedReference ? { reference: trimmedReference } : {}),
      };
    }
    if (body.amountMinor > limitMinor) return;
    const payload = { kind, orderId: target.orderId, ...body };
    const lock = opening?.recovery.admit(target, kind, body, () => requestKeys.keyFor(payload));
    if (opening && !lock) return;
    const idempotencyKey = lock?.key ?? requestKeys.keyFor(payload);
    if (!recovery.begin()) return;
    // The promise settles even if the private form unmounts. A retired, mismatched
    // or otherwise unconfirmed result retains the original exact payload and key.
    void mutation.mutateAsync({ body, idempotencyKey }).then(
      (result) => {
        if (
          !isCurrent() ||
          (opening && (!lock || !ledgerEntryMatches(result, lock, opening.memberId)))
        ) {
          recovery.update({
            pending: false,
            error: new Error('The result could not be confirmed in this opening.'),
          });
          return;
        }
        requestKeys.release(payload, idempotencyKey);
        if (opening && lock) opening.recovery.release(target, lock);
        recovery.update({
          amountText: '',
          reference: '',
          recordedMessage: `${copy.title}: ${formatMinorAmount(body.amountMinor)} recorded.`,
          pending: false,
          error: null,
        });
      },
      (error: unknown) => recovery.update({ pending: false, error })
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
      {unresolvedNotice}
      {noticeError ? (
        <OrderNotice
          error={noticeError}
          onRetry={isRetrySafe(noticeError) && !retryUnavailable && !pending ? submit : undefined}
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
          editable={!locked && !pending}
          invalid={Boolean(amountError)}
          keyboardType="decimal-pad"
          onChangeText={(value) => {
            update({ amountText: value, clientAmountError: null });
          }}
          placeholder="0.00"
          testID={`ledger-${kind}-amount`}
          value={amountText}
        />
      </FormField>
      <Box className="gap-2">
        <Text variant="label">Method</Text>
        <PaymentMethodOptions
          disabled={locked || pending}
          onChange={(method: PaymentMethod) => update({ method })}
          value={method}
        />
      </Box>
      <FormField label="Reference (optional)" hint="A UPI transaction ID or cheque number">
        <TextInput
          accessibilityLabel="Reference"
          editable={!locked && !pending}
          maxLength={PAYMENT_REFERENCE_MAX_LENGTH}
          onChangeText={(reference) => update({ reference })}
          testID={`ledger-${kind}-reference`}
          value={reference}
        />
      </FormField>
      <Button
        disabled={pending || mutation.isPending || retryUnavailable}
        label={copy.submit}
        loading={pending || mutation.isPending}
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
