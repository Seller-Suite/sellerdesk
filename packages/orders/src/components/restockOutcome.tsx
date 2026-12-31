import { Text } from '@repo/ui';

import { ORDER_DETAIL_STRINGS, RESTOCK_FORM_STRINGS } from '../constants';
import type { RestockMutation } from '../hooks/useRestockReturn';
import type { OrderErrorView } from '../types';
import { RestockPreconditionError, toOrderErrorView } from '../utils';

import { OrderNotice } from './orderNotice';

export type RestockOutcomeProps = {
  restock: RestockMutation;
};

/** Maps a refused restock to the copy the seller needs: a repeated line with another quantity gets its own sentence. */
function restockErrorView(error: OrderErrorView): OrderErrorView {
  return error.kind === 'idempotencyConflict'
    ? { ...error, message: ORDER_DETAIL_STRINGS.restockConflict }
    : error;
}

/**
 * What the last restock did, shown for as long as the record is on screen: the units the server restocked, or
 * its refusal. It lives outside the form because a restock that uses up the last open line removes the form,
 * and the seller must still see the confirmation. After a dropped connection no retry is offered, because the
 * restock may already be saved; the stock record below refreshes to show what the server holds.
 */
export function RestockOutcome({ restock }: RestockOutcomeProps) {
  const notSent = restock.error instanceof RestockPreconditionError ? restock.error : null;
  const error =
    restock.isError && !notSent ? restockErrorView(toOrderErrorView(restock.error)) : null;
  const units = restock.isSuccess
    ? restock.data.restocked.reduce((total, line) => total + line.quantity, 0)
    : null;

  return (
    <>
      {units !== null ? (
        <Text
          accessibilityLiveRegion="polite"
          className="text-success"
          testID="restock-recorded"
          variant="label"
        >
          {`Restocked ${units} unit${units === 1 ? '' : 's'}.`}
        </Text>
      ) : null}
      {notSent ? (
        <OrderNotice
          error={{
            kind: 'validation',
            message: RESTOCK_FORM_STRINGS.preconditionFailed[notSent.reason],
            fields: {},
          }}
          testID="restock-not-sent"
        />
      ) : null}
      {error ? <OrderNotice error={error} testID="restock-error" /> : null}
      {error && (error.kind === 'network' || error.kind === 'unknown') ? (
        <Text className="text-muted-foreground" variant="caption">
          {ORDER_DETAIL_STRINGS.unconfirmedChangeNote}
        </Text>
      ) : null}
    </>
  );
}
