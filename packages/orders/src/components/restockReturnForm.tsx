import { Box, Button, FormField, Text, TextInput } from '@repo/ui';
import type { RestockLineInput } from '@repo/api-client';
import { useState } from 'react';

import type { OrderTarget } from '../api/orderRequests';
import { ORDER_DETAIL_STRINGS, RESTOCK_FORM_STRINGS } from '../constants';
import { useRestockReturn } from '../hooks/useRestockReturn';
import type { OrderDetailView, OrderErrorView } from '../types';
import { toOrderErrorView } from '../utils';

import { OrderNotice } from './orderNotice';

export type RestockReturnFormProps = {
  order: OrderDetailView;
  target: OrderTarget;
  /** False when the signed-in role may not restock; the server checks it again. */
  permitted: boolean;
};

/** Turns the typed quantities into request lines, returning a message for each line that is not a whole number within its ordered quantity. */
function buildRestockLines(
  order: OrderDetailView,
  quantities: Record<string, string>
): { lines: RestockLineInput[]; lineErrors: Record<string, string> } {
  const lines: RestockLineInput[] = [];
  const lineErrors: Record<string, string> = {};
  for (const item of order.items) {
    const text = (quantities[item.lineId] ?? '').trim();
    if (text === '') {
      continue;
    }
    const quantity = Number(text);
    if (!/^\d+$/.test(text) || quantity < 1 || quantity > item.quantity) {
      lineErrors[item.lineId] = `Enter a whole number from 1 to ${item.quantity}.`;
      continue;
    }
    lines.push({ orderItemId: item.lineId, quantity });
  }
  return { lines, lineErrors };
}

/** Maps a refused restock to the copy the seller needs: a repeated line with another quantity gets its own sentence. */
function restockErrorView(error: OrderErrorView): OrderErrorView {
  return error.kind === 'idempotencyConflict'
    ? { ...error, message: ORDER_DETAIL_STRINGS.restockConflict }
    : error;
}

/**
 * Restocks inspected goods of a received return, a quantity per line, once per line. Each quantity is
 * checked against the line's ordered quantity before sending; the server decides the rest and its answer
 * is shown, not guessed.
 */
export function RestockReturnForm({ order, target, permitted }: RestockReturnFormProps) {
  const restock = useRestockReturn(target);
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [lineErrors, setLineErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [restockedMessage, setRestockedMessage] = useState<string | null>(null);
  const error = restock.isError ? restockErrorView(toOrderErrorView(restock.error)) : null;

  /** Checks every typed line, then sends the lines that have a quantity once. */
  function submit() {
    const { lines, lineErrors: nextLineErrors } = buildRestockLines(order, quantities);
    setLineErrors(nextLineErrors);
    setFormError(null);
    setRestockedMessage(null);
    if (Object.keys(nextLineErrors).length > 0) {
      return;
    }
    if (lines.length === 0) {
      setFormError('Enter a quantity for at least one line.');
      return;
    }
    restock.mutate(lines, {
      onSuccess: (result) => {
        const units = result.restocked.reduce((total, line) => total + line.quantity, 0);
        setQuantities({});
        setRestockedMessage(`Restocked ${units} unit${units === 1 ? '' : 's'}.`);
      },
    });
  }

  return (
    <Box className="gap-3 border-t border-border pt-3" testID="restock-form">
      <Text accessibilityRole="header" variant="label">
        {RESTOCK_FORM_STRINGS.title}
      </Text>
      <Text className="text-muted-foreground" variant="caption">
        {RESTOCK_FORM_STRINGS.body}
      </Text>
      <Text className="text-muted-foreground" variant="caption">
        {ORDER_DETAIL_STRINGS.noRestockHistory}
      </Text>
      {restockedMessage ? (
        <Text
          accessibilityLiveRegion="polite"
          className="text-success"
          testID="restock-recorded"
          variant="label"
        >
          {restockedMessage}
        </Text>
      ) : null}
      {error ? <OrderNotice error={error} testID="restock-error" /> : null}
      {error && (error.kind === 'network' || error.kind === 'unknown') ? (
        <Text className="text-muted-foreground" variant="caption">
          {ORDER_DETAIL_STRINGS.unconfirmedChangeNote}
        </Text>
      ) : null}
      {formError ? (
        <Text className="text-destructive" role="alert" variant="caption">
          {formError}
        </Text>
      ) : null}
      {order.items.map((item) => (
        <FormField
          error={lineErrors[item.lineId]}
          hint={`Ordered ${item.quantity}`}
          key={item.lineId}
          label={`Restock: ${item.productName}`}
        >
          <TextInput
            accessibilityLabel={`Restock quantity for ${item.productName}`}
            editable={permitted}
            invalid={Boolean(lineErrors[item.lineId])}
            keyboardType="number-pad"
            onChangeText={(value) =>
              setQuantities((current) => ({ ...current, [item.lineId]: value }))
            }
            testID={`restock-quantity-${item.lineId}`}
            value={quantities[item.lineId] ?? ''}
          />
        </FormField>
      ))}
      <Button
        disabled={!permitted || restock.isPending}
        label={RESTOCK_FORM_STRINGS.submit}
        loading={restock.isPending}
        onPress={submit}
        testID="restock-submit"
      />
    </Box>
  );
}
