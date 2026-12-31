import { Avatar, Banner, Button, ChannelBadge, SkeletonRow, Text } from '@repo/ui';
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { AppState, FlatList, View } from 'react-native';

import {
  useAppActive,
  useInboxConversation,
  useInboxTimeline,
  useMarkConversationRead,
  useOnline,
} from './hooks';
import { MessageBubble } from './messageBubble';
import { receivedStrings } from './strings';
import type { InboxScope, MarkReadRequest } from './types';
import {
  canAutoMarkRead,
  dedupeTimelineNewestFirst,
  findNewestMessageId,
  resolveConversationName,
} from './utils';
import { isThreadNotFoundError, useInboxVisit } from './visit';

type ConversationDetailProps = {
  scope: InboxScope;
  conversationId: string;
  onBack?: () => void;
  onThreadGone: (conversationId: string) => void;
};

// Reads one conversation. While either read has failed or the device is offline, nothing cached is shown, not even the contact,
// and a thread is marked read only while it is fresh, active and authorised.
export function ConversationDetail({
  scope,
  conversationId,
  onBack,
  onThreadGone,
}: ConversationDetailProps) {
  const visit = useInboxVisit();
  const detail = useInboxConversation(scope, conversationId);
  const timeline = useInboxTimeline(scope, conversationId);
  const appActive = useAppActive();
  const online = useOnline();
  const registration = useRef({ active: false, generation: 0 });
  const markedThrough = useRef<string | undefined>(undefined);

  // Registers this thread before the screen is painted and retires it the moment it goes, bumping a generation each time, so a
  // read requested by an earlier registration or a callback kept from an older render can never pass for the live thread.
  useLayoutEffect(() => {
    const live = registration.current;
    live.generation += 1;
    live.active = true;
    return () => {
      live.active = false;
      live.generation += 1;
    };
  }, [conversationId, visit]);
  // Answers at send time whether this request still comes from the live registration of this thread on an active app.
  const isCurrent = useCallback(
    (request: MarkReadRequest) =>
      registration.current.active &&
      request.generation === registration.current.generation &&
      visit.isOpen() &&
      AppState.currentState === 'active',
    [visit]
  );
  const { mutate: markConversationRead } = useMarkConversationRead(
    scope,
    conversationId,
    isCurrent
  );

  const offline = !online || detail.fetchStatus === 'paused' || timeline.fetchStatus === 'paused';
  const failed = detail.isError || timeline.isError;
  const unavailable = failed || offline;
  const gone = isThreadNotFoundError(detail.error) || isThreadNotFoundError(timeline.error);
  const detailFresh = detail.isSuccess && !detail.isFetching && !unavailable;
  const timelineFresh = timeline.isSuccess && !timeline.isFetching && !unavailable;
  const newestMessageId = findNewestMessageId(timeline.data?.pages[0]?.items);
  const needsRead = Boolean(
    detail.data && (detail.data.unreadCount > 0 || detail.data.forcedUnread)
  );

  // A thread that no longer exists in this workspace is dropped by the screen that owns the selection.
  useEffect(() => {
    if (gone) onThreadGone(conversationId);
  }, [gone, conversationId, onThreadGone]);

  // Marks the newest message read once per message, and only when every condition of canAutoMarkRead holds.
  useEffect(() => {
    const shouldMark = canAutoMarkRead({
      canMarkRead: scope.canMarkRead,
      visitOpen: visit.isOpen(),
      threadActive: registration.current.active,
      appActive,
      detailFresh,
      timelineFresh,
      needsRead,
      newestMessageId,
      markedThroughMessageId: markedThrough.current,
    });
    if (!shouldMark || !newestMessageId) return;
    markedThrough.current = newestMessageId;
    markConversationRead(
      { throughMessageId: newestMessageId, generation: registration.current.generation },
      {
        onError: () => {
          if (markedThrough.current === newestMessageId) markedThrough.current = undefined;
        },
      }
    );
  }, [
    scope.canMarkRead,
    visit,
    appActive,
    detailFresh,
    timelineFresh,
    needsRead,
    newestMessageId,
    markConversationRead,
  ]);

  const pending = !unavailable && (detail.isPending || timeline.isPending);
  const showThread = !unavailable && detail.isSuccess && timeline.isSuccess;
  const entries = showThread
    ? dedupeTimelineNewestFirst(timeline.data.pages.map((page) => page.items))
    : [];
  const contact = showThread ? detail.data : undefined;
  const name = contact ? resolveConversationName(contact) : receivedStrings.conversationTitle;
  const phone = contact?.contact.phone;

  return (
    <View className="min-h-0 flex-1 bg-background" testID="conversation-detail">
      <View className="flex-row items-center gap-3 border-b border-border bg-card px-3 py-3">
        {onBack ? (
          <Button label={receivedStrings.back} onPress={onBack} size="sm" variant="secondary" />
        ) : null}
        {contact ? (
          <>
            <View>
              <Avatar name={name} />
              <ChannelBadge className="absolute -bottom-1 -right-1" type={contact.channelType} />
            </View>
            <View className="min-w-0 flex-1">
              <Text accessibilityRole="header" numberOfLines={1} variant="title">
                {name}
              </Text>
              <Text className="text-muted-foreground" numberOfLines={1} variant="caption">
                {receivedStrings.channelLabel[contact.channelType]}
                {phone ? ` · ${phone}` : ''}
              </Text>
            </View>
          </>
        ) : (
          <Text accessibilityRole="header" variant="title">
            {name}
          </Text>
        )}
      </View>
      {unavailable ? (
        <View className="gap-2 p-4">
          <Text accessibilityRole="alert">
            {offline && !failed
              ? receivedStrings.offline
              : detail.isError
                ? receivedStrings.detailError
                : receivedStrings.timelineError}
          </Text>
          <Button
            label={receivedStrings.retry}
            onPress={() => {
              void detail.refetch();
              void timeline.refetch();
            }}
          />
        </View>
      ) : pending ? (
        <View className="gap-2 p-3">
          <SkeletonRow />
          <SkeletonRow />
          <SkeletonRow />
        </View>
      ) : (
        <FlatList
          inverted
          className="min-h-0 flex-1"
          contentContainerClassName="gap-2 p-3"
          data={entries}
          keyExtractor={(entry) => (entry.kind === 'message' ? entry.message.id : entry.event.id)}
          renderItem={({ item }) => <MessageBubble entry={item} timeZone={scope.timezone} />}
          ListFooterComponent={
            timeline.hasNextPage ? (
              <Button
                label={receivedStrings.loadEarlier}
                loading={timeline.isFetchingNextPage}
                onPress={() => void timeline.fetchNextPage()}
                variant="secondary"
              />
            ) : null
          }
          ListEmptyComponent={
            <Text className="text-center text-muted-foreground">
              {receivedStrings.noMessagesYet}
            </Text>
          }
        />
      )}
      <View className="gap-2 border-t border-border p-3">
        {contact?.window.state === 'expired' ? (
          <Banner tone="info">{receivedStrings.windowExpired}</Banner>
        ) : null}
        <Banner tone="info">{receivedStrings.receiveOnly}</Banner>
      </View>
    </View>
  );
}
