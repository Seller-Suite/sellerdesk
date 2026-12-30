import { Text } from '@repo/ui';
import { View } from 'react-native';

import type { LoadedStockSummary } from './types';

/** One labelled count tile. */
function SummaryTile({ label, value }: { label: string; value: number }) {
  return (
    <View
      accessible
      accessibilityLabel={`${label}: ${value}`}
      className="min-w-28 flex-1 gap-1 rounded-lg border border-border bg-card p-3"
    >
      <Text className="text-muted-foreground" variant="label">
        {label}
      </Text>
      <Text variant="title">{value}</Text>
    </View>
  );
}

/** Variant counts above the search; scope is stated so a partial load is never read as a total. */
export function StockSummary({
  summary,
  hasMore,
}: {
  summary: LoadedStockSummary;
  hasMore: boolean;
}) {
  return (
    <View className="mb-3 gap-2">
      <View className="flex-row flex-wrap gap-2">
        <SummaryTile
          label={hasMore ? 'Variants loaded' : 'Variants'}
          value={summary.loadedVariants}
        />
        <SummaryTile
          label={hasMore ? 'Out of stock (loaded)' : 'Out of stock'}
          value={summary.outOfStockVariants}
        />
        <SummaryTile
          label={hasMore ? 'Has reserved (loaded)' : 'Has reserved'}
          value={summary.reservedVariants}
        />
      </View>
      <Text className="text-muted-foreground" variant="bodyCompact">
        {hasMore
          ? 'More variants are available. Counts cover loaded variants only.'
          : 'All matching variants are loaded.'}
      </Text>
    </View>
  );
}
