import { Button, Text } from '@repo/ui';
import { View } from 'react-native';

import { CUSTOMER_SEGMENT_MESSAGES } from './constants';
import type { CustomerSegmentFailureKind } from './types';

type FailureProps = {
  kind: CustomerSegmentFailureKind;
  failedMessage: string;
  onRetry: () => void;
};

/** Failure card: a refusal offers no retry; only a transient failure does. */
export function SegmentFailureNotice({ kind, failedMessage, onRetry }: FailureProps) {
  const message = kind === 'forbidden' ? CUSTOMER_SEGMENT_MESSAGES.forbidden : failedMessage;
  return (
    <View className="gap-2 rounded-lg border border-border bg-card p-4">
      <Text accessibilityRole="alert">{message}</Text>
      {kind === 'failed' ? <Button label="Try again" onPress={onRetry} /> : null}
    </View>
  );
}

/** Centered informational card used for idle, empty and unavailable states. */
export function SegmentInfoNotice({ title, message }: { title?: string; message: string }) {
  return (
    <View className="gap-2 rounded-lg border border-border bg-card p-4">
      {title ? <Text variant="title">{title}</Text> : null}
      <Text className="text-muted-foreground">{message}</Text>
    </View>
  );
}
