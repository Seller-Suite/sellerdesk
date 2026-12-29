import { Button, Text, TextInput } from '@repo/ui';
import { useState, type ReactElement } from 'react';
import { FlatList, View } from 'react-native';

/** Applies literal search only on submit, avoiding transient requests for every edit. */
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
  return (
    <View className="mb-3 gap-2">
      <View className="gap-2 lg:flex-row lg:items-center">
        <TextInput
          accessibilityLabel={label}
          placeholder={label}
          value={draft}
          maxLength={200}
          onChangeText={setDraft}
          invalid={invalid}
          className="lg:flex-1"
        />
        <Button label="Search" disabled={invalid} onPress={() => onSearch(draft.trim())} />
        <Button
          label="Clear search"
          variant="secondary"
          onPress={() => {
            setDraft('');
            onSearch('');
          }}
        />
      </View>
      {invalid ? (
        <Text accessibilityRole="alert" className="text-destructive">
          Remove unsupported characters.
        </Text>
      ) : null}
    </View>
  );
}

type Props<T> = {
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
        <Text accessibilityRole="alert">{errorMessage}</Text>
        <Button label="Try again" onPress={onRetry} />
      </View>
    );
  if (pending) return <Text accessibilityRole="text">Loading catalog…</Text>;
  return (
    <FlatList
      data={items}
      keyExtractor={(item) => item.id}
      renderItem={({ item }) => renderRow(item)}
      refreshing={refreshing}
      onRefresh={onRetry}
      contentContainerClassName="pb-24"
      ListEmptyComponent={
        <View className="gap-2 rounded-lg border border-border bg-card p-4">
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
