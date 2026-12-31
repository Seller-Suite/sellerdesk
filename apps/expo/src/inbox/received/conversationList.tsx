import { InboxTab, type InboxConversationListItem, type InboxCounts } from '@repo/contracts';
import { Button, EmptyState, SearchInput, Segmented, SkeletonRow, Text } from '@repo/ui';
import type { ReactNode } from 'react';
import { FlatList, View } from 'react-native';

import { INBOX_TABS, SEARCH_MAX_LENGTH } from './constants';
import { ConversationRow } from './conversationRow';
import { receivedStrings } from './strings';
import { resolveEmptyMessage } from './utils';

const TAB_LABELS: Record<InboxTab, string> = {
  [InboxTab.ALL]: receivedStrings.tabAll,
  [InboxTab.UNREAD]: receivedStrings.tabUnread,
  [InboxTab.NEEDS_ACTION]: receivedStrings.tabNeedsAction,
  [InboxTab.RESOLVED]: receivedStrings.tabResolved,
};
const SKELETON_ROW_COUNT = 5;

type ConversationListProps = {
  tab: InboxTab;
  onTabChange: (tab: InboxTab) => void;
  hasActiveFilters: boolean;
  searchDraft: string;
  searchInvalid: boolean;
  searchApplied: boolean;
  onSearchDraftChange: (text: string) => void;
  onSearchSubmit: () => void;
  onSearchClear: () => void;
  filterControl?: ReactNode;
  limitedAt?: number;
  counts: InboxCounts | undefined;
  items: InboxConversationListItem[];
  pending: boolean;
  failed: boolean;
  offline: boolean;
  refreshing: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  selectedId: string | undefined;
  now: Date;
  timeZone: string;
  onOpen: (conversationId: string) => void;
  onRefresh: () => void;
  onLoadMore: () => void;
};

// The filter tabs, search, refresh and the conversation rows with their loading, error, empty and no-results states.
export function ConversationList({
  tab,
  onTabChange,
  hasActiveFilters,
  searchDraft,
  searchInvalid,
  searchApplied,
  onSearchDraftChange,
  onSearchSubmit,
  onSearchClear,
  filterControl,
  limitedAt,
  counts,
  items,
  pending,
  failed,
  offline,
  refreshing,
  hasMore,
  loadingMore,
  selectedId,
  now,
  timeZone,
  onOpen,
  onRefresh,
  onLoadMore,
}: ConversationListProps) {
  return (
    <View className="min-h-0 flex-1 bg-card" testID="conversation-list">
      <View className="gap-3 border-b border-border p-3">
        <View className="flex-row items-center justify-between gap-2">
          <Text accessibilityRole="header" variant="title">
            {receivedStrings.title}
          </Text>
          <Button
            label={receivedStrings.refresh}
            loading={refreshing}
            onPress={onRefresh}
            size="sm"
            variant="secondary"
          />
        </View>
        <Segmented
          accessibilityLabel={receivedStrings.tabsLabel}
          items={INBOX_TABS.map(({ key, countKey }) => ({
            key,
            label: TAB_LABELS[key],
            count: counts?.[countKey],
          }))}
          onChange={(key) => onTabChange(key as InboxTab)}
          value={tab}
        />
        <View className="flex-row items-center gap-2">
          <View className="min-w-0 flex-1">
            <SearchInput
              accessibilityLabel={receivedStrings.searchLabel}
              autoCapitalize="none"
              autoCorrect={false}
              clearAccessibilityLabel={receivedStrings.searchClear}
              maxLength={SEARCH_MAX_LENGTH}
              onChangeText={onSearchDraftChange}
              onClear={onSearchClear}
              onSubmitEditing={onSearchSubmit}
              placeholder={receivedStrings.searchLabel}
              value={searchDraft}
            />
          </View>
          <Button
            label={receivedStrings.searchFind}
            onPress={onSearchSubmit}
            size="sm"
            variant="secondary"
          />
        </View>
        {searchInvalid ? (
          <Text accessibilityRole="alert" className="text-destructive" variant="caption">
            {receivedStrings.searchInvalid}
          </Text>
        ) : null}
        {searchApplied ? (
          <Text className="text-muted-foreground" variant="caption">
            {receivedStrings.searchActive}
          </Text>
        ) : null}
        {filterControl}
      </View>
      {failed ? (
        <View className="gap-2 p-4">
          <Text accessibilityRole="alert">
            {offline ? receivedStrings.offline : receivedStrings.listError}
          </Text>
          <Button label={receivedStrings.retry} onPress={onRefresh} />
        </View>
      ) : pending ? (
        <View>
          {Array.from({ length: SKELETON_ROW_COUNT }, (_, index) => (
            <SkeletonRow key={index} accessibilityLabel={receivedStrings.loadingInbox} />
          ))}
        </View>
      ) : (
        <FlatList
          className="min-h-0 flex-1"
          data={items}
          keyExtractor={(item) => item.id}
          renderItem={({ item }) => (
            <ConversationRow
              item={item}
              now={now}
              onOpen={onOpen}
              selected={item.id === selectedId}
              timeZone={timeZone}
            />
          )}
          refreshing={refreshing}
          onRefresh={onRefresh}
          onEndReached={() => {
            if (hasMore && !loadingMore) onLoadMore();
          }}
          ListEmptyComponent={
            hasActiveFilters || searchApplied ? (
              <EmptyState
                description={
                  hasActiveFilters
                    ? receivedStrings.noResultsFilteredBody
                    : receivedStrings.noResultsBody
                }
                icon="search"
                title={receivedStrings.noResultsTitle}
              />
            ) : (
              <EmptyState
                description={resolveEmptyMessage(tab)}
                icon="messageCircle"
                title={receivedStrings.emptyTitle}
              />
            )
          }
          ListFooterComponent={
            hasMore ? (
              <Button
                label={receivedStrings.loadMore}
                loading={loadingMore}
                onPress={onLoadMore}
                variant="secondary"
              />
            ) : limitedAt ? (
              <Text className="p-3 text-muted-foreground" variant="caption">
                {receivedStrings.listLimited(limitedAt)}
              </Text>
            ) : null
          }
        />
      )}
    </View>
  );
}
