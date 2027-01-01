import type { InboxConversationListItem } from '@repo/contracts';
import { Avatar, Badge, ChannelBadge, Pressable, Text } from '@repo/ui';
import { View } from 'react-native';

import { receivedStrings } from './strings';
import {
  formatConversationTime,
  resolveConversationName,
  resolveConversationPreview,
} from './utils';

type ConversationRowProps = {
  item: InboxConversationListItem;
  selected: boolean;
  now: Date;
  timeZone: string;
  onOpen: (conversationId: string) => void;
};

// One conversation: channel, name, last message, time, an unread badge and a text Needs action marker. The phone number is masked here, never shown in full.
export function ConversationRow({ item, selected, now, timeZone, onOpen }: ConversationRowProps) {
  const name = resolveConversationName(item);
  const preview = resolveConversationPreview(item);
  const unread = item.unreadCount > 0;
  return (
    <Pressable
      accessibilityLabel={receivedStrings.conversationLabel(
        name,
        preview,
        item.unreadCount,
        item.needsAction
      )}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      className={`min-h-16 flex-row items-center gap-3 border-b border-border px-3 py-3 ${selected ? 'bg-accent' : 'bg-card'}`}
      onPress={() => onOpen(item.id)}
      testID={`conversation-row-${item.id}`}
    >
      <View>
        <Avatar name={name} />
        <ChannelBadge className="absolute -bottom-1 -right-1" type={item.channelType} />
      </View>
      <View className="min-w-0 flex-1 gap-1">
        <View className="flex-row items-center justify-between gap-2">
          <Text
            className={unread ? 'flex-1 font-bold text-foreground' : 'flex-1 text-foreground'}
            numberOfLines={1}
            variant="label"
          >
            {name}
          </Text>
          <Text className="text-muted-foreground" variant="caption">
            {formatConversationTime(item.sortAt, now, timeZone)}
          </Text>
        </View>
        <View className="flex-row items-center justify-between gap-2">
          <Text
            className={unread ? 'flex-1 text-foreground' : 'flex-1 text-muted-foreground'}
            numberOfLines={1}
            variant="caption"
          >
            {preview || receivedStrings.noMessagesYet}
          </Text>
          <Badge
            accessibilityLabel={receivedStrings.unreadCount(item.unreadCount)}
            count={item.unreadCount}
          />
        </View>
        {item.needsAction ? (
          <Text
            className="self-start rounded-full bg-warning-subtle px-2 text-warning"
            testID={`conversation-needs-action-${item.id}`}
            variant="caption"
          >
            {receivedStrings.needsAction}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}
