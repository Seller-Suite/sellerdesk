import { Button, Text, TextInput } from '@repo/ui';
import { useLayoutEffect, useRef, useState, type ReactElement } from 'react';
import { FlatList, View } from 'react-native';

/**
 * Applies literal search only on keyboard submit or the Search button, never while editing.
 * The controls stay mounted across applied searches so keyboard focus is not discarded.
 */
export function CatalogSearch({
  label,
  search,
  onSearch,
}: {
  label: string;
  search: string;
  onSearch: (value: string) => void;
}) {
  const [draft, setDraft] = useState(search);
  const invalid = draft.includes('\0');
  // The draft is mirrored synchronously so a callback can tell it was captured before the latest edit.
  const currentDraft = useRef(search);
  // Each render owns a token; only the latest committed render's callbacks may act.
  const generation = {};
  const committedGeneration = useRef<object | null>(null);
  useLayoutEffect(() => {
    committedGeneration.current = generation;
  });
  useLayoutEffect(
    () => () => {
      committedGeneration.current = null;
    },
    []
  );
  // True only for callbacks from the latest committed render that still match the typed draft.
  function isCurrentHandler() {
    return committedGeneration.current === generation && currentDraft.current === draft;
  }
  // Records an edit at once, before any re-render, so earlier callbacks stop acting immediately.
  function changeDraft(value: string) {
    currentDraft.current = value;
    setDraft(value);
  }
  // Submits the trimmed draft once; stale callbacks, retired controls and unsupported drafts send nothing.
  function submitSearch() {
    if (isCurrentHandler() && !invalid) onSearch(draft.trim());
  }
  // Clears the draft and applied search, unless this callback predates a newer edit or render.
  function clearSearch() {
    if (!isCurrentHandler()) return;
    changeDraft('');
    onSearch('');
  }
  return (
    <View accessibilityRole="search" className="mb-3 gap-2">
      <View className="gap-2 lg:flex-row lg:items-center">
        <TextInput
          accessibilityLabel={label}
          placeholder={label}
          value={draft}
          maxLength={200}
          onChangeText={changeDraft}
          onSubmitEditing={submitSearch}
          returnKeyType="search"
          invalid={invalid}
          className="lg:flex-1"
        />
        <Button label="Search" disabled={invalid} onPress={submitSearch} />
        <Button label="Clear search" variant="secondary" onPress={clearSearch} />
      </View>
      {invalid ? (
        <Text
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
          className="text-destructive"
        >
          Remove unsupported characters.
        </Text>
      ) : null}
    </View>
  );
}

type Props<T> = {
  label: string;
  items: T[];
  pending: boolean;
  failed: boolean;
  refreshing: boolean;
  more: boolean;
  loadingMore: boolean;
  emptyTitle: string;
  emptyMessage: string;
  errorMessage: string;
  onRetry: () => void;
  onMore: () => void;
  renderRow: (item: T) => ReactElement;
};

/** Virtualized read-only results with separate failure, loading, empty and paging states. */
export function CatalogResults<T extends { id: string }>({
  label,
  items,
  pending,
  failed,
  refreshing,
  more,
  loadingMore,
  emptyTitle,
  emptyMessage,
  errorMessage,
  onRetry,
  onMore,
  renderRow,
}: Props<T>) {
  if (failed)
    return (
      <View className="gap-2 rounded-lg border border-border bg-card p-4">
        <Text accessibilityRole="alert" accessibilityLiveRegion="assertive">
          {errorMessage}
        </Text>
        <Button label="Try again" loading={refreshing} onPress={onRetry} />
      </View>
    );
  if (pending)
    return (
      <Text
        accessibilityRole="progressbar"
        accessibilityState={{ busy: true }}
        accessibilityLiveRegion="polite"
      >
        Loading catalog…
      </Text>
    );
  return (
    <FlatList
      accessibilityLabel={label}
      accessibilityState={{ busy: refreshing || loadingMore }}
      data={items}
      keyExtractor={(item) => item.id}
      renderItem={({ item }) => renderRow(item)}
      refreshing={refreshing}
      onRefresh={onRetry}
      className="min-h-0 flex-1"
      contentContainerClassName="pb-24"
      ListEmptyComponent={
        <View
          accessibilityLiveRegion="polite"
          className="gap-2 rounded-lg border border-border bg-card p-4"
        >
          <Text variant="title">{emptyTitle}</Text>
          <Text className="text-muted-foreground">{emptyMessage}</Text>
        </View>
      }
      ListFooterComponent={
        more ? (
          <Button label="Load more" variant="secondary" loading={loadingMore} onPress={onMore} />
        ) : null
      }
    />
  );
}
