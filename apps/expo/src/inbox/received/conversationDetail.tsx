import { useQueryClient } from '@tanstack/react-query';
import { Avatar, Banner, Button, ChannelBadge, DividerHandle, SkeletonRow, Text } from '@repo/ui';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useMemo,
  useReducer,
  useId,
  useState,
} from 'react';
import { AppState, FlatList, View } from 'react-native';

import { LinkedCustomerPanel } from '../customerPanel/linkedCustomerPanel';
import { useConversationActions } from './useConversationActions';
import {
  inboxKeys,
  useAppActive,
  useInboxConversation,
  useInboxTimeline,
  useMarkConversationRead,
  useOnline,
} from './hooks';
import { ConversationActions } from './conversationActions';
import { MessageBubble } from './messageBubble';
import { receivedStrings } from './strings';
import type { ConversationAction, InboxScope, MarkReadRequest } from './types';
import {
  canAutoMarkRead,
  dedupeTimelineNewestFirst,
  findNewestMessageId,
  resolveConversationName,
} from './utils';
import { InboxVisitClosedError, isThreadNotFoundError, useInboxVisit } from './visit';

type ConversationDetailProps = {
  scope: InboxScope;
  conversationId: string;
  onBack?: () => void;
  wide?: boolean;
  isOpeningCurrent?: () => boolean;
  openingSignal?: AbortSignal;
  openingId?: number;
  onThreadGone: (conversationId: string) => void;
  // Called once the server has marked this conversation unread, so the screen can leave it instead of reading it again at once.
  onMarkedUnread?: () => void;
};

// Reads one conversation. While either read has failed or the device is offline, nothing cached is shown, not even the contact,
// and a thread is marked read only while it is fresh, active and authorised.
export function ConversationDetail({
  scope,
  conversationId,
  onBack,
  wide = false,
  isOpeningCurrent,
  openingSignal,
  openingId,
  onThreadGone,
  onMarkedUnread,
}: ConversationDetailProps) {
  const visit = useInboxVisit();
  const [panel, setPanel] = useState<{ controller: AbortController; id: number } | null>(null);
  const panelRef = useRef<typeof panel>(null);
  const panelSequence = useRef(0);
  const defaultPanelOpened = useRef(false);
  useLayoutEffect(
    () => () => {
      panelRef.current?.controller.abort();
      panelRef.current = null;
    },
    []
  );
  const queryClient = useQueryClient();
  const instanceId = useId();
  const [openingRegistration, renewOpening] = useReducer((n: number) => n + 1, 0);
  const commandOpening = useMemo(() => {
    const controller = new AbortController();
    return {
      signal: controller.signal,
      registration: openingRegistration,
      retire: () => controller.abort(),
      isCurrent: () =>
        !controller.signal.aborted &&
        (scope.commandOpening?.isCurrent() ?? true) &&
        !openingSignal?.aborted,
    };
  }, [scope.commandOpening, openingSignal, openingRegistration]);
  useLayoutEffect(() => {
    // Layout effect replay must never revive an aborted controller. Re-register
    // a fresh child opening and leave every retained callback tied to the old one.
    if (commandOpening.signal.aborted) {
      renewOpening();
      return;
    }
    const abort = commandOpening.retire;
    const signals = [scope.commandOpening?.signal, openingSignal];
    for (const signal of signals) {
      if (signal?.aborted) abort();
      else signal?.addEventListener('abort', abort, { once: true });
    }
    return () => {
      abort();
      signals.forEach((signal) => signal?.removeEventListener('abort', abort));
    };
  }, [commandOpening, scope.commandOpening, openingSignal]);
  const childScope = useMemo(
    () => ({
      ...scope,
      commandOpening,
      threadOpeningId: `${instanceId}:${openingId ?? 0}:${openingRegistration}`,
    }),
    [scope, commandOpening, instanceId, openingId, openingRegistration]
  );
  const detail = useInboxConversation(childScope, conversationId);
  const timeline = useInboxTimeline(childScope, conversationId);
  const detailReadCount = queryClient.getQueryState(
    inboxKeys.conversation(childScope, conversationId)
  )?.dataUpdateCount;
  const timelineReadCount = queryClient.getQueryState(
    inboxKeys.timeline(childScope, conversationId)
  )?.dataUpdateCount;
  const appActive = useAppActive();
  const online = useOnline();
  const registration = useRef<object | null>(null);
  const openingToken = useMemo(() => ({}), [commandOpening]); // eslint-disable-line react-hooks/exhaustive-deps
  const committedOpening = useRef<object | null>(null);
  useLayoutEffect(() => {
    committedOpening.current = openingToken;
    return () => {
      if (committedOpening.current === openingToken) committedOpening.current = null;
    };
  }, [openingToken]);
  const isCanonicalCurrent = useCallback(
    (requested: object) =>
      committedOpening.current === requested &&
      requested === openingToken &&
      commandOpening.isCurrent() &&
      scope.commandOpening?.isCurrent() === true &&
      isOpeningCurrent?.() === true &&
      visit.isOpen() &&
      AppState.currentState === 'active',
    [openingToken, commandOpening, scope.commandOpening, isOpeningCurrent, visit]
  );
  const flight = useRef<{ generation: object; token: object; settled: boolean } | null>(null);
  const markedThrough = useRef<string | undefined>(undefined);

  // Registers this thread before the screen is painted and retires it the moment it goes, bumping a generation each time, so a
  // read requested by an earlier registration or a callback kept from an older render can never pass for the live thread.
  const generation = useMemo(
    () => ({}),
    // Only an opaque token enters the mutation cache, not customer/timeline records.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      conversationId,
      visit,
      commandOpening,
      detail.data,
      timeline.data,
      detail.dataUpdatedAt,
      timeline.dataUpdatedAt,
      detailReadCount,
      timelineReadCount,
    ]
  );
  useLayoutEffect(() => {
    registration.current = generation;
    if (flight.current?.settled && flight.current.generation !== generation) flight.current = null;
    return () => {
      if (registration.current === generation) registration.current = null;
    };
  }, [generation]);
  // Answers at send time whether this request still comes from the live registration of this thread on an active app.
  const isGenerationCurrent = useCallback(
    (requested: object | number) =>
      registration.current === requested &&
      requested === generation &&
      commandOpening.isCurrent() &&
      scope.commandOpening?.isCurrent() === true &&
      isOpeningCurrent?.() === true &&
      visit.isOpen() &&
      AppState.currentState === 'active' &&
      queryClient.getQueryState(inboxKeys.conversation(childScope, conversationId))?.data ===
        detail.data &&
      queryClient.getQueryState(inboxKeys.timeline(childScope, conversationId))?.data ===
        timeline.data &&
      queryClient.getQueryState(inboxKeys.conversation(childScope, conversationId))
        ?.dataUpdatedAt === detail.dataUpdatedAt &&
      queryClient.getQueryState(inboxKeys.timeline(childScope, conversationId))?.dataUpdatedAt ===
        timeline.dataUpdatedAt &&
      queryClient.getQueryState(inboxKeys.conversation(childScope, conversationId))
        ?.dataUpdateCount === detailReadCount &&
      queryClient.getQueryState(inboxKeys.timeline(childScope, conversationId))?.dataUpdateCount ===
        timelineReadCount,
    [
      visit,
      generation,
      commandOpening,
      scope,
      childScope,
      isOpeningCurrent,
      queryClient,
      conversationId,
      detail.data,
      detail.dataUpdatedAt,
      timeline.data,
      timeline.dataUpdatedAt,
      detailReadCount,
      timelineReadCount,
    ]
  );
  const isCurrent = useCallback(
    (request: MarkReadRequest) => isGenerationCurrent(request.generation),
    [isGenerationCurrent]
  );
  const { mutate: markConversationRead } = useMarkConversationRead(
    childScope,
    conversationId,
    isCurrent
  );
  const actions = useConversationActions(
    childScope,
    conversationId,
    isGenerationCurrent,
    isCanonicalCurrent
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
    if (gone && isOpeningCurrent?.() === true) onThreadGone(conversationId);
  }, [gone, conversationId, onThreadGone, isOpeningCurrent]);

  // Marks the newest message read once per message, and only when every condition of canAutoMarkRead holds.
  useEffect(() => {
    const shouldMark = canAutoMarkRead({
      canMarkRead: scope.canMarkRead,
      visitOpen: visit.isOpen(),
      threadActive: isGenerationCurrent(generation) && !flight.current,
      appActive,
      detailFresh,
      timelineFresh,
      needsRead,
      newestMessageId,
      markedThroughMessageId: markedThrough.current,
    });
    if (!shouldMark || !newestMessageId) return;
    const token = {};
    flight.current = { generation, token, settled: false };
    markedThrough.current = newestMessageId;
    markConversationRead(
      { throughMessageId: newestMessageId, generation },
      {
        onError: () => {
          if (isGenerationCurrent(generation) && markedThrough.current === newestMessageId)
            markedThrough.current = undefined;
        },
        onSettled: (_data, error) => {
          if (flight.current?.token !== token) return;
          if (error || registration.current !== generation) flight.current = null;
          else flight.current.settled = true;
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
    isGenerationCurrent,
    generation,
  ]);

  const pending = !unavailable && (detail.isPending || timeline.isPending);
  const showThread = !unavailable && detail.isSuccess && timeline.isSuccess;
  const entries = showThread
    ? dedupeTimelineNewestFirst(timeline.data.pages.map((page) => page.items))
    : [];
  const contact = showThread ? detail.data : undefined;
  const customerId = contact?.customer?.id;
  const canShowPanel = Boolean(
    scope.sessionId &&
    contact &&
    detailFresh &&
    timelineFresh &&
    appActive &&
    scope.commandOpening?.isCurrent() &&
    isOpeningCurrent?.()
  );
  const controlsToken = useMemo(() => ({}), [panel, generation]); // eslint-disable-line react-hooks/exhaustive-deps
  const currentControls = useRef<object | null>(null);
  useLayoutEffect(() => {
    currentControls.current = controlsToken;
    return () => {
      if (currentControls.current === controlsToken) currentControls.current = null;
    };
  }, [controlsToken]);
  const closePanel = useCallback(() => {
    if (panelRef.current !== panel || currentControls.current !== controlsToken) return;
    currentControls.current = null;
    defaultPanelOpened.current = true;
    panel?.controller.abort();
    panelRef.current = null;
    setPanel(null);
  }, [panel, controlsToken]);
  const isPanelCurrent = useCallback(
    () =>
      Boolean(
        panel &&
        panelRef.current === panel &&
        !panel.controller.signal.aborted &&
        canShowPanel &&
        isGenerationCurrent(generation) &&
        queryClient.getQueryState(inboxKeys.conversation(childScope, conversationId))?.status ===
          'success' &&
        queryClient.getQueryState(inboxKeys.conversation(childScope, conversationId))
          ?.fetchStatus === 'idle' &&
        queryClient.getQueryState(inboxKeys.timeline(childScope, conversationId))?.status ===
          'success' &&
        queryClient.getQueryState(inboxKeys.timeline(childScope, conversationId))?.fetchStatus ===
          'idle'
      ),
    [panel, canShowPanel, isGenerationCurrent, generation, queryClient, childScope, conversationId]
  );
  const openPanel = useCallback(() => {
    if (
      panelRef.current ||
      currentControls.current !== controlsToken ||
      !canShowPanel ||
      !isGenerationCurrent(generation)
    )
      return;
    currentControls.current = null;
    defaultPanelOpened.current = true;
    const next = { controller: new AbortController(), id: ++panelSequence.current };
    panelRef.current = next;
    setPanel(next);
  }, [controlsToken, canShowPanel, isGenerationCurrent, generation]);
  useEffect(() => {
    if (!wide || !canShowPanel || defaultPanelOpened.current) return;
    let active = true;
    void Promise.resolve().then(() => {
      if (active && !defaultPanelOpened.current) openPanel();
    });
    return () => {
      active = false;
    };
  }, [wide, canShowPanel, openPanel]);
  const showPanel = Boolean(panel && canShowPanel);
  const name = contact ? resolveConversationName(contact) : receivedStrings.conversationTitle;
  const phone = contact?.contact.phone;
  // Seller actions need the permission to reply and a detail that is on screen now, never a cached one.
  const canAct =
    scope.canMarkRead &&
    detailFresh &&
    timelineFresh &&
    Boolean(contact) &&
    appActive &&
    commandOpening.isCurrent() &&
    scope.commandOpening?.isCurrent() === true;
  // Runs one seller action from the live registration; leaving the conversation after a mark-unread keeps it from being read again.
  const runAction = (action: ConversationAction) => {
    if (actions.isPending || flight.current || !canAct || !isGenerationCurrent(generation)) return;
    const token = {};
    flight.current = { generation, token, settled: false };
    actions.mutate(
      { action, generation, opening: openingToken },
      {
        onSuccess: () => {
          if (action === 'unread' && isCanonicalCurrent(openingToken)) onMarkedUnread?.();
        },
        onError: (error) => {
          if (isCanonicalCurrent(openingToken) && isThreadNotFoundError(error))
            onThreadGone(conversationId);
        },
        onSettled: (_data, error) => {
          if (flight.current?.token !== token) return;
          if (error || registration.current !== generation) flight.current = null;
          else flight.current.settled = true;
        },
      }
    );
  };

  return (
    <View className="min-h-0 flex-1 flex-row bg-background" testID="conversation-detail">
      <View
        className="min-h-0 min-w-0 flex-1"
        style={!wide && showPanel ? { display: 'none' } : undefined}
        accessibilityElementsHidden={!wide && showPanel}
        importantForAccessibility={!wide && showPanel ? 'no-hide-descendants' : 'auto'}
      >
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
                  {contact.status === 'resolved' ? ` · ${receivedStrings.resolved}` : ''}
                </Text>
              </View>
            </>
          ) : (
            <Text accessibilityRole="header" variant="title">
              {name}
            </Text>
          )}
          {!wide && canShowPanel ? (
            <Button label="Customer details" size="sm" variant="secondary" onPress={openPanel} />
          ) : null}
        </View>
        {canAct && contact ? (
          <ConversationActions
            failed={actions.isError && !(actions.error instanceof InboxVisitClosedError)}
            onAction={runAction}
            pendingAction={actions.isPending ? actions.variables?.action : undefined}
            status={contact.status}
          />
        ) : null}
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
      {wide && canShowPanel ? (
        <DividerHandle
          isOpen={showPanel}
          onToggle={showPanel ? closePanel : openPanel}
          hideLabel="Collapse customer panel"
          showLabel="Expand customer panel"
        />
      ) : null}
      {showPanel && panel ? (
        <LinkedCustomerPanel
          key={panel.id}
          scope={scope}
          conversationId={conversationId}
          customerId={customerId}
          isCurrent={isPanelCurrent}
          signal={panel.controller.signal}
          onClose={closePanel}
          wide={wide}
        />
      ) : null}
    </View>
  );
}
