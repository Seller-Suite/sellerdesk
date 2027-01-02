import { Box, Button, FormField, Text, TextInput } from '@repo/ui';
import type { RecordLedgerEntryInput } from '@repo/contracts';
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';

import {
  LEDGER_FORM_STRINGS,
  ORDER_DETAIL_STRINGS,
  PAYMENT_REFERENCE_MAX_LENGTH,
  type PaymentMethod,
} from '../constants';
import { formatMinorAmount, parseRupeeAmount } from '../utils';

import type { LedgerEntryFormProps } from './ledgerEntryForm';
import { PaymentMethodOptions } from './paymentMethodOptions';

type Snapshot = Readonly<{
  status: 'checking' | 'ready' | 'busy' | 'blocked' | 'committed' | 'discarded' | 'retired';
}>;

/** Staged injection only. No legacy transport or mutation is exposed through this interface. */
export type RegisteredLedger = Readonly<{
  orderId: string;
  userId: string;
  workspaceId: string;
  isCurrent: () => boolean;
  canSubmit: (kind: RecordLedgerEntryInput['kind']) => boolean;
  getSnapshot: () => Snapshot;
  subscribe: (notify: () => void) => () => void;
  inspect: () => unknown;
  resolve: (expected: Snapshot, explicitFence?: boolean) => unknown;
  submit: (expected: Snapshot, orderId: string, input: RecordLedgerEntryInput) => unknown;
}>;

export function RegisteredLedgerStatus({
  ledger,
  orderId,
}: {
  ledger: RegisteredLedger;
  orderId: string;
}) {
  const state = useSyncExternalStore(ledger.subscribe, ledger.getSnapshot, ledger.getSnapshot);
  const visit = useRef<object | null>(null);
  const proof = { ledger, orderId };
  useLayoutEffect(() => {
    visit.current = proof;
    if (ledger.orderId === orderId && ledger.isCurrent()) void ledger.inspect();
    return () => {
      visit.current = null;
    };
  });
  if (ledger.orderId !== orderId || !ledger.isCurrent() || state.status === 'retired')
    return <Text accessibilityRole="alert">Payment recovery is unavailable in this opening.</Text>;
  if (state.status === 'ready') return null;
  const resolve = (explicitFence: boolean) => {
    if (
      visit.current === proof &&
      ledger.orderId === orderId &&
      ledger.getSnapshot() === state &&
      ledger.isCurrent()
    )
      void ledger.resolve(state, explicitFence);
  };
  return (
    <Box className="gap-2" testID="registered-ledger-status">
      <Text accessibilityRole="alert">
        {state.status === 'committed'
          ? 'The server confirmed an earlier payment or refund. Refresh the order before continuing.'
          : state.status === 'discarded'
            ? 'The server confirmed the earlier attempt was not recorded. Refresh before continuing.'
            : state.status === 'blocked'
              ? 'An earlier operation could not be confirmed. New payments and refunds are blocked.'
              : 'Checking payment recovery…'}
      </Text>
      {state.status === 'blocked' ? (
        <>
          <Button label="Check status" onPress={() => resolve(false)} />
          <Button
            label="Cancel unresolved attempt if not recorded"
            variant="secondary"
            onPress={() => resolve(true)}
          />
        </>
      ) : null}
    </Box>
  );
}

type Props = LedgerEntryFormProps & { ledger: RegisteredLedger };

/** Uses the canonical amount parser, method options, role/availability inputs and server-derived limit.
 * The staged form never mounts the legacy mutation or a legacy replay control. */
export function RegisteredLedgerEntryForm({
  kind,
  target,
  limitMinor,
  available,
  permitted,
  unavailableReason,
  ledger,
}: Props) {
  const state = useSyncExternalStore(ledger.subscribe, ledger.getSnapshot, ledger.getSnapshot);
  const [draft, setDraft] = useState<{ amount: string; method: PaymentMethod; reference: string }>({
    amount: '',
    method: 'upi',
    reference: '',
  });
  const currentDraft = useRef(draft);
  const [error, setError] = useState<string>();
  const admission = useRef<object | null>(null);
  // Commit exact latest eligibility, not a mutable lookup of a newer opening.
  const proof = {
    ledger,
    kind,
    orderId: target.orderId,
    limitMinor,
    available,
    permitted,
  };
  useLayoutEffect(() => {
    admission.current = proof;
    return () => {
      admission.current = null;
    };
  });
  const copy = LEDGER_FORM_STRINGS[kind];
  const ready = ledger.orderId === target.orderId && ledger.isCurrent() && state.status === 'ready';
  const enabled = available && permitted && ready && ledger.canSubmit(kind);
  function live() {
    return (
      admission.current === proof &&
      ledger.getSnapshot() === state &&
      currentDraft.current === draft &&
      ledger.isCurrent() &&
      ledger.canSubmit(kind) &&
      enabled
    );
  }
  function update(patch: Partial<typeof draft>) {
    if (!live()) return;
    const next = { ...draft, ...patch };
    currentDraft.current = next;
    setDraft(next);
    setError(undefined);
  }
  function submit() {
    if (!live()) return;
    const amount = parseRupeeAmount(draft.amount);
    if (!amount.ok) {
      setError(amount.message);
      return;
    }
    if (amount.minor > limitMinor) {
      setError(`Enter an amount up to ${formatMinorAmount(limitMinor)}.`);
      return;
    }
    const reference = draft.reference.trim();
    void ledger.submit(state, target.orderId, {
      kind,
      amountMinor: amount.minor,
      method: draft.method,
      ...(reference ? { reference } : {}),
    });
  }

  if (!ledger.isCurrent() || state.status === 'retired' || ledger.orderId !== target.orderId) {
    return null;
  }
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
  return (
    <Box className="gap-3 border-t border-border pt-3" testID={`registered-ledger-${kind}-form`}>
      <Text accessibilityRole="header" variant="label">
        {copy.title}
      </Text>
      <FormField
        error={error}
        hint={`Up to ${formatMinorAmount(limitMinor)}`}
        label="Amount (₹)"
        required
      >
        <TextInput
          accessibilityLabel="Amount in rupees"
          editable={enabled}
          invalid={Boolean(error)}
          keyboardType="decimal-pad"
          onChangeText={(amount) => update({ amount })}
          placeholder="0.00"
          testID={`ledger-${kind}-amount`}
          value={draft.amount}
        />
      </FormField>
      <Box className="gap-2">
        <Text variant="label">Method</Text>
        <PaymentMethodOptions
          disabled={!enabled}
          onChange={(method) => update({ method })}
          value={draft.method}
        />
      </Box>
      <FormField label="Reference (optional)" hint="A UPI transaction ID or cheque number">
        <TextInput
          accessibilityLabel="Reference"
          editable={enabled}
          maxLength={PAYMENT_REFERENCE_MAX_LENGTH}
          onChangeText={(reference) => update({ reference })}
          testID={`ledger-${kind}-reference`}
          value={draft.reference}
        />
      </FormField>
      <Button
        disabled={!enabled}
        label={copy.submit}
        loading={state.status === 'busy'}
        onPress={submit}
        testID={`ledger-${kind}-submit`}
      />
    </Box>
  );
}
