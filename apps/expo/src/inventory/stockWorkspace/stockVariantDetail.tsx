import { Button, Text } from '@repo/ui';
import { View } from 'react-native';

import { formatCatalogPrice } from '../../catalog/utils';

import type { StockVariant, StockWorkspaceActions } from './types';
import { describeStockVariant } from './utils';

/** One labelled server stock figure. */
function DetailFigure({ label, value }: { label: string; value: number }) {
  return (
    <View
      accessible
      accessibilityLabel={`${label}: ${value}`}
      className="min-w-24 flex-1 gap-1 rounded-lg border border-border bg-muted p-3"
    >
      <Text className="text-muted-foreground" variant="label">
        {label}
      </Text>
      <Text variant="title">{value}</Text>
    </View>
  );
}

/** Selected variant's stock as reported by the server; action buttons exist only when wired. */
export function StockVariantDetail({
  variant,
  actions,
}: {
  variant: StockVariant;
  actions?: StockWorkspaceActions;
}) {
  const { onAdjustStock, onViewHistory } = actions ?? {};
  return (
    <View accessibilityLabel="Selected variant stock details" className="gap-4">
      <View className="gap-1">
        <Text accessibilityRole="header" variant="title" numberOfLines={3}>
          {variant.productName}
        </Text>
        <Text numberOfLines={2}>{describeStockVariant(variant)}</Text>
        <Text className="text-muted-foreground" numberOfLines={1}>
          {variant.sku ? `SKU: ${variant.sku}` : 'No SKU'}
        </Text>
        <Text>{formatCatalogPrice(variant.currency, variant.salePriceMinor)}</Text>
      </View>
      <View className="flex-row flex-wrap gap-2">
        <DetailFigure label="On hand" value={variant.onHand} />
        <DetailFigure label="Reserved" value={variant.reserved} />
        <DetailFigure label="Available" value={variant.available} />
      </View>
      <Text className="text-muted-foreground" variant="bodyCompact">
        Figures come from the latest loaded inventory snapshot. Available is on hand minus reserved.
      </Text>
      {onAdjustStock || onViewHistory ? (
        <View className="flex-row flex-wrap gap-2">
          {onAdjustStock ? (
            <Button label="Adjust stock" onPress={() => onAdjustStock(variant)} />
          ) : null}
          {onViewHistory ? (
            <Button
              label="View history"
              variant="secondary"
              onPress={() => onViewHistory(variant)}
            />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
