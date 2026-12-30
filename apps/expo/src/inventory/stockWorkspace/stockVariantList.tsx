import { Button, Pressable, Text } from '@repo/ui';
import { FlatList, View } from 'react-native';
import type { ReactElement } from 'react';

import { STOCK_LIST_LABEL } from './constants';
import type { StockVariant } from './types';
import { describeStockRow, describeStockVariant } from './utils';

/** A stock figure cell; the label shows inline only where there is no column header. */
function StockCell({
  label,
  value,
  showLabel,
}: {
  label: string;
  value: number;
  showLabel: boolean;
}) {
  return (
    <View className={showLabel ? 'min-w-0 flex-1 items-start gap-1' : 'w-24 items-end gap-1'}>
      {showLabel ? (
        <Text className="text-muted-foreground" variant="label">
          {label}
        </Text>
      ) : null}
      <Text variant="title">{value}</Text>
    </View>
  );
}

/** Column titles shown on wide layouts, matching the row cell order. */
function ColumnHeader() {
  return (
    <View className="mb-2 flex-row items-center gap-3 px-3">
      <Text className="flex-1 text-muted-foreground" variant="label">
        Variant
      </Text>
      {['On hand', 'Reserved', 'Available'].map((title) => (
        <Text key={title} className="w-24 text-right text-muted-foreground" variant="label">
          {title}
        </Text>
      ))}
    </View>
  );
}

/** Selectable variant row with server on-hand, reserved and available figures. */
function StockVariantRow({
  variant,
  selected,
  showLabels,
  onSelect,
}: {
  variant: StockVariant;
  selected: boolean;
  showLabels: boolean;
  onSelect: () => void;
}) {
  return (
    <Pressable
      accessibilityLabel={describeStockRow(variant)}
      accessibilityState={{ selected }}
      onPress={onSelect}
      className={`mb-2 min-h-16 gap-3 rounded-lg border p-3 ${showLabels ? 'flex-col' : 'flex-row items-center'} ${selected ? 'border-primary bg-accent' : 'border-border bg-card'}`}
    >
      <View className={showLabels ? 'min-w-0 gap-1' : 'min-w-0 flex-1 gap-1'}>
        <Text variant="title" numberOfLines={2}>
          {variant.productName}
        </Text>
        <Text numberOfLines={showLabels ? 2 : 1}>{describeStockVariant(variant)}</Text>
        <Text className="text-muted-foreground" numberOfLines={showLabels ? 2 : 1}>
          {variant.sku ? `SKU: ${variant.sku}` : 'No SKU'}
        </Text>
      </View>
      <View className="flex-row gap-3">
        <StockCell label="On hand" value={variant.onHand} showLabel={showLabels} />
        <StockCell label="Reserved" value={variant.reserved} showLabel={showLabels} />
        <StockCell label="Available" value={variant.available} showLabel={showLabels} />
      </View>
    </Pressable>
  );
}

type StockVariantListProps = {
  variants: StockVariant[];
  selectedId: string | undefined;
  wide: boolean;
  header?: ReactElement;
  notice?: ReactElement | null;
  emptyContent?: ReactElement | null;
  refreshing: boolean;
  canLoadMore: boolean;
  loadingMore: boolean;
  limitReached: boolean;
  emptyTitle: string;
  emptyMessage: string;
  onSelect: (variant: StockVariant) => void;
  onRefresh: () => void;
  onLoadMore: () => void;
};

/** Virtualized master list; selection, paging and refresh are all delegated to the owner. */
export function StockVariantList({
  variants,
  selectedId,
  wide,
  header,
  notice,
  emptyContent,
  refreshing,
  canLoadMore,
  loadingMore,
  limitReached,
  emptyTitle,
  emptyMessage,
  onSelect,
  onRefresh,
  onLoadMore,
}: StockVariantListProps) {
  return (
    <FlatList
      accessibilityLabel={STOCK_LIST_LABEL}
      data={variants}
      keyExtractor={(variant) => variant.id}
      extraData={selectedId}
      refreshing={refreshing}
      onRefresh={onRefresh}
      className="min-h-0 flex-1"
      contentContainerClassName="pb-24"
      keyboardShouldPersistTaps="handled"
      ListHeaderComponent={
        <>
          {header}
          {notice}
          {wide && variants.length > 0 ? <ColumnHeader /> : null}
        </>
      }
      renderItem={({ item }) => (
        <StockVariantRow
          variant={item}
          selected={item.id === selectedId}
          showLabels={!wide}
          onSelect={() => onSelect(item)}
        />
      )}
      ListEmptyComponent={
        emptyContent ?? (
          <View className="gap-2 rounded-lg border border-border bg-card p-4">
            <Text variant="title">{emptyTitle}</Text>
            <Text className="text-muted-foreground">{emptyMessage}</Text>
          </View>
        )
      }
      ListFooterComponent={
        limitReached ? (
          <Text className="text-muted-foreground">
            Showing the first variants only. Search by name or SKU to narrow the results.
          </Text>
        ) : canLoadMore ? (
          <Button
            label="Load more"
            variant="secondary"
            loading={loadingMore}
            onPress={onLoadMore}
          />
        ) : null
      }
    />
  );
}
