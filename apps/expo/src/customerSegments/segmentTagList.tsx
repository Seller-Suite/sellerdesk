import { Button, Text } from '@repo/ui';
import { FlatList, Pressable, View } from 'react-native';

import { CUSTOMER_SEGMENT_MESSAGES } from './constants';
import { SegmentFailureNotice, SegmentInfoNotice } from './segmentNotice';
import type { CustomerSegmentFailureKind, CustomerSegmentTagPage } from './types';
import { formatSegmentCount } from './utils';

type Tag = CustomerSegmentTagPage['items'][number];

type Props = {
  pending: boolean;
  failure: CustomerSegmentFailureKind | null;
  items: readonly Tag[];
  hasMore: boolean;
  limited: boolean;
  loadingMore: boolean;
  selectedTagId: string | null;
  onRetry: () => void;
  onLoadMore: () => void;
  onSelect: (tagId: string) => void;
};

/** Existing-tag picker with explicit loading, failure, empty and load-more states; a failed later page keeps loaded rows. */
export function SegmentTagList({
  pending,
  failure,
  items,
  hasMore,
  limited,
  loadingMore,
  selectedTagId,
  onRetry,
  onLoadMore,
  onSelect,
}: Props) {
  if (failure && items.length === 0)
    return (
      <SegmentFailureNotice
        kind={failure}
        failedMessage={CUSTOMER_SEGMENT_MESSAGES.tagsFailed}
        onRetry={onRetry}
      />
    );
  if (pending) return <Text accessibilityRole="text">{CUSTOMER_SEGMENT_MESSAGES.loadingTags}</Text>;
  if (items.length === 0)
    return (
      <SegmentInfoNotice
        title={CUSTOMER_SEGMENT_MESSAGES.noTags}
        message={CUSTOMER_SEGMENT_MESSAGES.noTagsHint}
      />
    );
  return (
    <FlatList
      data={items}
      keyExtractor={(item) => item.tagId}
      contentContainerClassName="gap-2 pb-24"
      renderItem={({ item }) => {
        const countLabel = formatSegmentCount(item.customerCount);
        const selected = item.tagId === selectedTagId;
        return (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${item.name}, ${countLabel}`}
            accessibilityState={{ selected }}
            className={`min-h-12 justify-center rounded-lg border border-border px-4 py-2 ${selected ? 'bg-accent' : 'bg-card'}`}
            onPress={() => onSelect(item.tagId)}
          >
            <Text numberOfLines={1}>{item.name}</Text>
            <Text variant="caption" className="text-muted-foreground">
              {countLabel}
            </Text>
          </Pressable>
        );
      }}
      ListFooterComponent={
        <View className="gap-2 pt-2">
          {failure ? (
            <SegmentFailureNotice
              kind={failure}
              failedMessage={CUSTOMER_SEGMENT_MESSAGES.tagsFailed}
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
                  ? CUSTOMER_SEGMENT_MESSAGES.loadingTags
                  : CUSTOMER_SEGMENT_MESSAGES.loadMoreTags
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
