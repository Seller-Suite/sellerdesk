import { Banner, Box, Button, Text } from '@repo/ui';

import { ORDER_DETAIL_STRINGS } from '../constants';
import type { OrderErrorView } from '../types';

export type OrderNoticeProps = {
  error: OrderErrorView;
  /** Shown as a retry when the failed request is safe to send again (idempotent or a read). */
  onRetry?: () => void;
  /** Shown as a reload when the screen must look at the order again before doing anything else. */
  onReload?: () => void;
  testID?: string;
};

/** Shows a failed request in plain words, its per-field messages, and the one recovery that is safe for it. */
export function OrderNotice({ error, onRetry, onReload, testID }: OrderNoticeProps) {
  const isGate = error.kind === 'gate';
  const fieldMessages = Object.entries(error.fields);
  return (
    <Banner testID={testID} tone={isGate ? 'info' : 'error'}>
      <Box className="min-w-0 flex-1 gap-2">
        <Text variant="label">{error.message}</Text>
        {fieldMessages.map(([field, message]) => (
          <Text key={field} className="text-destructive" variant="caption">
            {message}
          </Text>
        ))}
        {onReload || onRetry ? (
          <Box className="flex-row flex-wrap gap-2">
            {onReload ? (
              <Button
                label={ORDER_DETAIL_STRINGS.reloadLabel}
                onPress={onReload}
                size="sm"
                variant="secondary"
              />
            ) : null}
            {onRetry ? (
              <Button
                label={ORDER_DETAIL_STRINGS.retryLabel}
                onPress={onRetry}
                size="sm"
                variant="secondary"
              />
            ) : null}
          </Box>
        ) : null}
      </Box>
    </Banner>
  );
}
