import { Button, Text } from '@repo/ui';
import { View } from 'react-native';

import { CUSTOMER_MESSAGES } from './constants';
import type { CustomerFailureKind } from './types';

type Props = {
  kind: CustomerFailureKind;
  failedMessage: string;
  onRetry: () => void;
};

/** Failure card: a refusal offers no retry; only a transient failure does. */
export function CustomerFailureNotice({ kind, failedMessage, onRetry }: Props) {
  const message = kind === 'forbidden' ? CUSTOMER_MESSAGES.forbidden : failedMessage;
  return (
    <View className="gap-2 rounded-lg border border-border bg-card p-4">
      <Text accessibilityRole="alert">{message}</Text>
      {kind === 'failed' ? <Button label="Try again" onPress={onRetry} /> : null}
    </View>
  );
}

/** Centered informational card used for idle, empty and unavailable states. */
export function CustomerInfoNotice({ title, message }: { title?: string; message: string }) {
  return (
    <View className="gap-2 rounded-lg border border-border bg-card p-4">
      {title ? <Text variant="title">{title}</Text> : null}
      <Text className="text-muted-foreground">{message}</Text>
    </View>
  );
}
