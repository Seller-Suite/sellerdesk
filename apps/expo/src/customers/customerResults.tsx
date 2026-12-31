import { Button, Text } from '@repo/ui';
import { useEffect, useRef } from 'react';
import { FlatList, Pressable, View } from 'react-native';

import { CUSTOMER_MESSAGES } from './constants';
import { CustomerFailureNotice, CustomerInfoNotice } from './customerNotice';
import type { CustomerFailureKind, CustomerListItem } from './types';
import { formatPhoneLast4 } from './utils';

type Props = {
  searched: boolean;
  pending: boolean;
  failure: CustomerFailureKind | null;
  items: readonly CustomerListItem[];
  hasMore: boolean;
  loadingMore: boolean;
  selectedId: string | null;
  /** The customer whose profile was just closed; the caller is handed that row's focus target once, then it is cleared. */
  returnFocusId: string | null;
  /** Receives the mounted row for the returning customer, or undefined when the list has not mounted that row. */
  onReturnFocus: (row: unknown) => void;
  onRetry: () => void;
  onLoadMore: () => void;
  onSelect: (customerId: string) => void;
};

/** Customer list with explicit loading, failure, empty and load-more states; a failed later page keeps loaded rows. */
export function CustomerResults({
  searched,
  pending,
  failure,
  items,
  hasMore,
  loadingMore,
  selectedId,
  returnFocusId,
  onReturnFocus,
  onRetry,
  onLoadMore,
  onSelect,
}: Props) {
  const rowRefs = useRef(new Map<string, unknown>());

  // Offers the row that opened the closed profile to the caller; a virtualized list may not have mounted it.
  useEffect(() => {
    if (returnFocusId !== null) onReturnFocus(rowRefs.current.get(returnFocusId));
  }, [returnFocusId, onReturnFocus]);

  if (failure && items.length === 0)
    return (
      <CustomerFailureNotice
        kind={failure}
        failedMessage={CUSTOMER_MESSAGES.listFailed}
        onRetry={onRetry}
      />
    );
  if (pending)
    return (
      <Text accessibilityRole="progressbar" accessibilityLiveRegion="polite">
        {CUSTOMER_MESSAGES.loading}
      </Text>
    );
  if (items.length === 0)
    return searched ? (
      <CustomerInfoNotice
        title={CUSTOMER_MESSAGES.noResults}
        message={CUSTOMER_MESSAGES.noResultsHint}
      />
    ) : (
      <CustomerInfoNotice
        title={CUSTOMER_MESSAGES.emptyDirectory}
        message={CUSTOMER_MESSAGES.emptyDirectoryHint}
      />
    );
  return (
    <FlatList
      data={items}
      keyExtractor={(item) => item.customerId}
      contentContainerClassName="gap-2 pb-24"
      renderItem={({ item }) => {
        const phone = formatPhoneLast4(item.phoneLast4);
        return (
          <Pressable
            ref={(node) => {
              if (node) rowRefs.current.set(item.customerId, node);
              else rowRefs.current.delete(item.customerId);
            }}
            accessibilityRole="button"
            accessibilityLabel={`View ${item.displayName}`}
            accessibilityState={{ selected: item.customerId === selectedId }}
            className={`min-h-12 justify-center rounded-lg border border-border px-4 py-2 ${item.customerId === selectedId ? 'bg-accent' : 'bg-card'}`}
            onPress={() => onSelect(item.customerId)}
          >
            <Text numberOfLines={1}>{item.displayName}</Text>
            {phone ? (
              <Text variant="caption" className="text-muted-foreground">
                {phone}
              </Text>
            ) : null}
          </Pressable>
        );
      }}
      ListFooterComponent={
        <View className="gap-2 pt-2">
          {failure ? (
            <CustomerFailureNotice
              kind={failure}
              failedMessage={CUSTOMER_MESSAGES.listFailed}
              onRetry={onLoadMore}
            />
          ) : null}
          {hasMore && !failure ? (
            <Button
              label={loadingMore ? CUSTOMER_MESSAGES.loading : CUSTOMER_MESSAGES.loadMore}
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
