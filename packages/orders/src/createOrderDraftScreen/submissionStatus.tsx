import { Box, Button, Text } from '@repo/ui';
import type { SubmissionState } from '../createOrderSubmission/types';
import { formatMinorAmount } from '../utils';
import { OFFLINE_RETRY_NOTICE } from './constants';

// Replace the editor during a request so the displayed actions cannot alter a pending order.
export function SubmissionStatus({
  state,
  retry,
  online = true,
  registeredRecovery = false,
}: {
  state: SubmissionState;
  retry: () => void;
  online?: boolean;
  registeredRecovery?: boolean;
}) {
  if (state.status === 'created') {
    const { order, replayed } = state.outcome;
    return (
      <Box className="gap-2" testID="draft-receipt">
        <Text variant="title" accessibilityRole="header">
          {replayed ? 'Order retrieved' : 'Order created'}
        </Text>
        <Text variant="body">{order.orderNumber}</Text>
        <Text variant="body">
          Recorded order total: {formatMinorAmount(order.totals.totalMinor)} {order.currency}
        </Text>
      </Box>
    );
  }
  if (state.status === 'uncertain')
    return (
      <Box className="gap-3">
        <Text variant="body">
          {registeredRecovery
            ? 'The order may already exist. Check its server status before creating another.'
            : 'The order may already exist. Retry only this same request or verify the order independently.'}
        </Text>
        {!online ? (
          <Text variant="body" accessibilityLiveRegion="polite" testID="draft-offline">
            {OFFLINE_RETRY_NOTICE}
          </Text>
        ) : null}
        <Button
          label={registeredRecovery ? 'Check status' : 'Retry same request'}
          onPress={retry}
          disabled={!online}
          testID="draft-retry"
        />
      </Box>
    );
  return (
    <Text variant="body" accessibilityLiveRegion="polite" testID="draft-status">
      {state.status === 'submitting'
        ? 'Sending order…'
        : state.status === 'completed'
          ? 'An order was already created from this opening. Start a new order to create another.'
          : state.status === 'reconciliationRequired'
            ? 'Verify the previous order before starting another from this opening or for this customer.'
            : state.status === 'rejected' && state.httpStatus === 503
              ? 'Order creation is unavailable.'
              : 'The order request was refused. Review it before starting a new draft.'}
    </Text>
  );
}
