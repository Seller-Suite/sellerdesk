import { Button, Text } from '@repo/ui';
import { FlatList, View } from 'react-native';

import { CUSTOMER_SEGMENT_MESSAGES } from './constants';
import { SegmentFailureNotice, SegmentInfoNotice } from './segmentNotice';
import type { CustomerSegmentFailureKind, CustomerSegmentMembersPage } from './types';
import { formatSegmentPhoneLast4 } from './utils';

type Member = CustomerSegmentMembersPage['items'][number];

type Props = {
  searched: boolean;
  pending: boolean;
  failure: CustomerSegmentFailureKind | null;
  items: readonly Member[];
  hasMore: boolean;
  limited: boolean;
  loadingMore: boolean;
  onRetry: () => void;
  onLoadMore: () => void;
};

/** Read-only member list for the selected tag, with explicit loading, failure, empty and load-more states. */
export function SegmentMemberList({
  searched,
  pending,
  failure,
  items,
  hasMore,
  limited,
  loadingMore,
  onRetry,
  onLoadMore,
}: Props) {
  if (failure && items.length === 0)
    return (
      <SegmentFailureNotice
        kind={failure}
        failedMessage={CUSTOMER_SEGMENT_MESSAGES.membersFailed}
        onRetry={onRetry}
      />
    );
  if (pending)
    return <Text accessibilityRole="text">{CUSTOMER_SEGMENT_MESSAGES.loadingMembers}</Text>;
  if (items.length === 0)
    return searched ? (
      <SegmentInfoNotice
        title={CUSTOMER_SEGMENT_MESSAGES.noResults}
        message={CUSTOMER_SEGMENT_MESSAGES.noResultsHint}
      />
    ) : (
      <SegmentInfoNotice
        title={CUSTOMER_SEGMENT_MESSAGES.emptyTag}
        message={CUSTOMER_SEGMENT_MESSAGES.emptyTagHint}
      />
    );
  return (
    <FlatList
      data={items}
      keyExtractor={(item) => item.customerId}
      contentContainerClassName="gap-2 pb-24"
      renderItem={({ item }) => {
        const phone = formatSegmentPhoneLast4(item.phoneLast4);
        return (
          <View className="min-h-12 justify-center rounded-lg border border-border bg-card px-4 py-2">
            <Text numberOfLines={1}>{item.displayName}</Text>
            {phone ? (
              <Text variant="caption" className="text-muted-foreground">
                {phone}
              </Text>
            ) : null}
          </View>
        );
      }}
      ListFooterComponent={
        <View className="gap-2 pt-2">
          {failure ? (
            <SegmentFailureNotice
              kind={failure}
              failedMessage={CUSTOMER_SEGMENT_MESSAGES.membersFailed}
              onRetry={onLoadMore}
            />
          ) : null}
          {limited && !failure ? (
            <Text accessibilityLiveRegion="polite" variant="caption">
              {CUSTOMER_SEGMENT_MESSAGES.limited}
            </Text>
          ) : null}
          {hasMore && !failure ? (
            <Button
              label={
                loadingMore
                  ? CUSTOMER_SEGMENT_MESSAGES.loadingMembers
                  : CUSTOMER_SEGMENT_MESSAGES.loadMore
              }
              variant="secondary"
              disabled={loadingMore}
              onPress={onLoadMore}
            />
          ) : null}
        </View>
      }
    />
  );
}
