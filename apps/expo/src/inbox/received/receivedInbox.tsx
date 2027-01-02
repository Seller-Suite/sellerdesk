import { useApiClient } from '@repo/api-client';
import { InboxTab } from '@repo/contracts';
import { Banner, EmptyState, PaneLayout, Text, useIsWideLayout } from '@repo/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ShellHeader } from '@/shell/shellHeader';

import { useInboxChannelRoster } from '../channelRoster';
import { findRosterChannel } from '../channelRoster/utils';
import {
  InboxFilterControl,
  useInboxConversationList,
  useInboxFilters,
  useInboxSearch,
} from '../filters';
import { useInboxRefreshCoordinator } from '../lifecycle/inboxRefreshBoundary';
import { InboxScreen } from '../inboxScreen';

import { ConversationDetail } from './conversationDetail';
import { ConversationList } from './conversationList';
import { inboxKeys, useInboxListVisit, useOnline, useVisitDenied } from './hooks';
import { receivedStrings } from './strings';
import type { InboxReaderMemory, InboxScope } from './types';

type ReceivedInboxProps = { scope: InboxScope; selectionMemory?: InboxReaderMemory };

// The seller's inbox of received conversations: tabs, explicit search, date filter, refresh, list and thread. A search is applied
// only by Find or Enter and travels only in a POST body. A workspace with no conversations keeps the first-time connect screen.
export function ReceivedInbox({ scope, selectionMemory }: ReceivedInboxProps) {
  const isWide = useIsWideLayout();
  const queryClient = useQueryClient();
  const lifecycle = useInboxRefreshCoordinator();
  const { top } = useSafeAreaInsets();
  const [tab, setTab] = useState<InboxTab>(selectionMemory?.getTab() ?? InboxTab.ALL);
  const currentTab = useRef(tab);
  const [selection, setSelection] = useState<
    | {
        conversationId: string;
        controller: AbortController;
        generation: number;
      }
    | undefined
  >(() => {
    const conversationId = selectionMemory?.getConversationId();
    return conversationId
      ? { conversationId, controller: new AbortController(), generation: 0 }
      : undefined;
  });
  const selectedId = selection?.conversationId;
  const selectionRef = useRef<typeof selection>(selection);
  const mountedSelection = useRef(false);
  const nextSelectionGeneration = useRef(0);
  const select = useCallback(
    (conversationId?: string) => {
      if (!mountedSelection.current || (scope.commandOpening && !scope.commandOpening.isCurrent()))
        return;
      selectionMemory?.setConversationId(conversationId);
      selectionRef.current?.controller.abort();
      const next = conversationId
        ? {
            conversationId,
            controller: new AbortController(),
            generation: ++nextSelectionGeneration.current,
          }
        : undefined;
      selectionRef.current = next;
      setSelection(next);
    },
    [selectionMemory, scope.commandOpening]
  );
  useLayoutEffect(() => {
    mountedSelection.current = true;
    // React can replay this layout effect with the same mounted state. Keep
    // the selection's id but never reuse the retired selection/controller.
    const retired = selectionRef.current;
    if (retired?.controller.signal.aborted) {
      const next = {
        conversationId: retired.conversationId,
        controller: new AbortController(),
        generation: ++nextSelectionGeneration.current,
      };
      selectionRef.current = next;
      setSelection(next);
    }
    return () => {
      mountedSelection.current = false;
      selectionRef.current?.controller.abort();
    };
  }, []);
  const [notice, setNotice] = useState<string>();
  const denied = useVisitDenied();
  const online = useOnline();
  const client = useApiClient();
  const listVisit = useInboxListVisit(scope.commandOpening?.signal);
  const filters = useInboxFilters(listVisit, undefined, selectionMemory?.filters);
  const search = useInboxSearch(listVisit, selectionMemory?.getSearch());
  const isListInputCurrent = () =>
    currentTab.current === tab && filters.isGenerationCurrent() && search.isGenerationCurrent();
  function changeTab(next: InboxTab) {
    if (!listVisit.isCurrent() || !isListInputCurrent() || next === tab) return;
    currentTab.current = next;
    setTab(next);
  }
  useLayoutEffect(() => {
    if (!selectionMemory || !listVisit.isCurrent()) return;
    selectionMemory.setTab(tab);
    selectionMemory.setSearch({
      draft: search.draft,
      committed: search.committed,
      generation: search.generation,
      invalid: search.invalid,
    });
  }, [
    selectionMemory,
    listVisit,
    tab,
    search.draft,
    search.committed,
    search.generation,
    search.invalid,
  ]);
  const keyPrefix = useMemo(() => inboxKeys.conversations(scope), [scope]);
  const channelsKeyPrefix = useMemo(() => inboxKeys.channels(scope), [scope]);
  // The channel roster for the filter selector: read-only, one visit, never inferred from conversations.
  const roster = useInboxChannelRoster({
    client,
    workspaceId: scope.workspaceId,
    keyPrefix: channelsKeyPrefix,
    expectedMemberId: scope.memberId,
    visit: listVisit,
    ready: online,
  });
  // The list reader is not ready while offline: it then purges its pages and reads nothing, and the first read after the
  // connection returns is a new epoch, so no page from before the outage can come back.
  // A carried channel is not a transport authority. Re-prove it against this connection's roster.
  const [provedChannel, setProvedChannel] = useState<string | undefined>();
  const appliedChannel = filters.applied.channelId;
  const settledRoster = roster.token !== undefined;
  const currentChannel =
    settledRoster && appliedChannel && findRosterChannel(roster.channels, appliedChannel)
      ? appliedChannel
      : undefined;
  // An ordinary roster refresh within this exact visit keeps its last proven applied channel.
  // A new visit starts with no proof and waits for its first fresh roster. A settled roster
  // that no longer contains the applied channel immediately blocks that filtered request.
  if (settledRoster && provedChannel !== currentChannel) setProvedChannel(currentChannel);
  const channelReady =
    !appliedChannel ||
    (settledRoster ? currentChannel === appliedChannel : provedChannel === appliedChannel);
  const query = useInboxConversationList({
    client,
    workspaceId: scope.workspaceId,
    keyPrefix,
    visit: listVisit,
    ready: online && channelReady,
    tab,
    search: search.committed,
    searchGeneration: search.generation,
    filters: filters.applied,
    generation: filters.generation,
    expectedMemberId: scope.memberId,
    isInputCurrent: isListInputCurrent,
  });
  // During a failure or an outage nothing cached is shown: no rows, no counts and no contacts. The outage is known the moment the
  // online state turns false, not only when a request pauses, and everything this visit cached is dropped then, so coming back
  // online means fresh reads from the server rather than a revival of what was cached before.
  const offline = !online || query.isPaused;
  const listUnavailable = query.isError || offline || !channelReady;
  const counts = listUnavailable ? undefined : query.counts;
  const items = useMemo(() => (listUnavailable ? [] : query.rows), [query.rows, listUnavailable]);
  // Re-read whenever the rows change so the relative times on the rows move forward on refresh.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const now = useMemo(() => new Date(), [query.rows]);

  // The reader registration of what this commit shows: the list reader's epoch and the ids of the rows that are drawn. It is
  // replaced on every commit and cleared before the next, so a handler kept from an earlier render can be told apart.
  const rendered = useRef({ epoch: -1, ids: new Set<string>() });
  useLayoutEffect(() => {
    rendered.current = { epoch: query.epoch, ids: new Set(items.map((row) => row.id)) };
    return () => {
      rendered.current = { epoch: -1, ids: new Set<string>() };
    };
  });
  const renderEpoch = query.epoch;
  // True only while this exact reader epoch is the registered one and the visit is open and not refused.
  const isReaderCurrent = (epoch: number) =>
    listVisit.isCurrent() &&
    isListInputCurrent() &&
    (!lifecycle || lifecycle.isActive()) &&
    rendered.current.epoch === epoch;

  // Reloads the list, the counts and the open thread together, so a refresh never leaves the thread behind the list.
  // A handler kept from an earlier epoch, a retired visit or an unregistered reader dispatches nothing.
  function refreshInbox() {
    if (!isReaderCurrent(renderEpoch)) return;
    if (lifecycle) lifecycle.requestRefresh();
    else void queryClient.invalidateQueries({ queryKey: inboxKeys.scope(scope) });
  }

  // Opens a thread only for a row this render drew, in this exact reader epoch, while the visit is open.
  function openConversation(conversationId: string) {
    if (!isReaderCurrent(renderEpoch) || !rendered.current.ids.has(conversationId)) return;
    setNotice(undefined);
    select(conversationId);
  }

  // A thread that no longer exists here is closed and the list is refreshed. Its own reads are collected as soon as it unmounts.
  const handleThreadGone = useCallback(
    (conversationId: string) => {
      if (
        !listVisit.isCurrent() ||
        (lifecycle && !lifecycle.isActive()) ||
        rendered.current.epoch === -1
      )
        return;
      if (selectionRef.current?.conversationId !== conversationId) return;
      select();
      setNotice(receivedStrings.threadGone);
      if (lifecycle) lifecycle.requestRefresh();
      else
        void queryClient.invalidateQueries({
          queryKey: [...inboxKeys.scope(scope), 'conversations'],
        });
    },
    [queryClient, scope, listVisit, lifecycle, select]
  );

  // Going offline drops every cached read of this visit, so nothing stale can be shown or marked read once the connection returns.
  useEffect(() => {
    if (!online) queryClient.removeQueries({ queryKey: inboxKeys.scope(scope) });
  }, [online, queryClient, scope]);

  // Once this visit is refused, every cached read of it is dropped; the screen below no longer shows a selection.
  useEffect(() => {
    if (denied) queryClient.removeQueries({ queryKey: inboxKeys.scope(scope) });
  }, [denied, queryClient, scope]);

  if (denied) {
    return (
      <View className="p-4" testID="inbox-access-changed">
        <Text accessibilityRole="alert">{receivedStrings.accessChanged}</Text>
      </View>
    );
  }

  const hasNoConversationsAtAll =
    tab === InboxTab.ALL &&
    filters.activeCount === 0 &&
    search.committed === undefined &&
    query.isSuccess &&
    counts?.all === 0;
  if (hasNoConversationsAtAll) return <InboxScreen />;

  return (
    <View
      className="min-h-0 flex-1 bg-background"
      style={isWide ? undefined : { paddingTop: top }}
      testID="received-inbox"
    >
      {!isWide && !selectedId ? <ShellHeader hasSidebar={false} /> : null}
      {notice ? <Banner tone="info">{notice}</Banner> : null}
      <PaneLayout
        detail={
          selectedId ? (
            <ConversationDetail
              key={`${scope.workspaceId}:${selectedId}:${selection?.generation}`}
              conversationId={selectedId}
              wide={isWide}
              isOpeningCurrent={() =>
                mountedSelection.current &&
                selectionRef.current === selection &&
                selection?.controller.signal.aborted === false
              }
              openingSignal={selection?.controller.signal}
              openingId={selection?.generation}
              onBack={
                isWide
                  ? undefined
                  : () => {
                      if (
                        selectionRef.current === selection &&
                        !selection?.controller.signal.aborted
                      )
                        select();
                    }
              }
              onThreadGone={handleThreadGone}
              onMarkedUnread={() => {
                if (selectionRef.current === selection && !selection?.controller.signal.aborted)
                  select();
              }}
              scope={scope}
            />
          ) : (
            <EmptyState
              description={receivedStrings.selectBody}
              icon="messageCircle"
              title={receivedStrings.selectPrompt}
            />
          )
        }
        list={
          <ConversationList
            counts={counts}
            failed={listUnavailable}
            offline={offline && !query.isError}
            filterControl={<InboxFilterControl filters={filters} roster={roster} />}
            hasActiveFilters={filters.activeCount > 0}
            onSearchClear={search.clear}
            onSearchDraftChange={search.edit}
            onSearchSubmit={search.submit}
            searchApplied={search.committed !== undefined}
            searchDraft={search.draft}
            searchInvalid={search.invalid}
            hasMore={query.hasNextPage}
            items={items}
            limitedAt={query.limited ? items.length : undefined}
            loadingMore={query.isFetchingNextPage}
            now={now}
            onLoadMore={query.loadMore}
            onOpen={openConversation}
            onRefresh={refreshInbox}
            onTabChange={changeTab}
            pending={query.isPending}
            refreshing={query.isRefetching && !query.isFetchingNextPage}
            selectedId={selectedId}
            tab={tab}
            timeZone={scope.timezone}
          />
        }
        mobilePane={selectedId ? 'detail' : 'list'}
      />
    </View>
  );
}
