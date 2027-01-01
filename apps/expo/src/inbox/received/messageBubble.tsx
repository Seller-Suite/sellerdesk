import { Text } from '@repo/ui';
import { View } from 'react-native';

import { deliveryPresentation } from './deliveryPresentation';
import { receivedStrings } from './strings';
import type { TimelineEntry } from './types';
import { describeMessageKind, formatMessageTime } from './utils';

type MessageBubbleProps = { entry: TimelineEntry; timeZone: string };

// Draws one timeline entry: a customer or seller message, a private note, or a quiet activity line.
export function MessageBubble({ entry, timeZone }: MessageBubbleProps) {
  if (entry.kind === 'event') {
    return (
      <View className="items-center py-1" testID={`timeline-event-${entry.event.id}`}>
        <Text className="text-muted-foreground" variant="caption">
          {receivedStrings.activity}
          {' · '}
          {formatMessageTime(entry.event.occurredAt, timeZone)}
        </Text>
      </View>
    );
  }
  const { message } = entry;
  const isOutgoing = message.direction === 'outgoing';
  const body = message.isDeleted
    ? receivedStrings.deletedMessage
    : message.content || describeMessageKind(message.kind);
  const delivery = deliveryPresentation(message);
  return (
    <View
      className={`max-w-md gap-1 rounded-lg px-3 py-2 ${isOutgoing ? 'self-end bg-accent' : 'self-start border border-border bg-card'}`}
      testID={`message-${message.id}`}
    >
      {message.isPrivate ? (
        <Text className="text-muted-foreground" variant="caption">
          {receivedStrings.privateNote}
        </Text>
      ) : null}
      <Text className={message.isDeleted ? 'italic text-muted-foreground' : 'text-foreground'}>
        {body}
      </Text>
      {message.contentTruncated ? (
        <Text className="text-muted-foreground" variant="caption">
          {receivedStrings.truncatedMessage}
        </Text>
      ) : null}
      {delivery.map(({ label, warning }) => (
        <Text
          accessibilityRole={warning ? 'alert' : undefined}
          className={warning ? 'text-destructive' : 'text-muted-foreground'}
          key={label}
          variant="caption"
        >
          {label}
        </Text>
      ))}
      <View className="flex-row items-center justify-end gap-2">
        <Text className="text-muted-foreground" variant="caption">
          {formatMessageTime(message.providerCreatedAt, timeZone)}
        </Text>
      </View>
    </View>
  );
}
