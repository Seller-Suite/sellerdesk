import type { CatalogProductsPage, CatalogVariantsPage } from '@repo/api-client';
import { Text, useScreenSize } from '@repo/ui';
import { Pressable, View } from 'react-native';

import { formatCatalogPrice } from './utils';

export type Product = CatalogProductsPage['items'][number];
export type Variant = CatalogVariantsPage['items'][number];

/** A compact product row. Aggregate stock is not available from this endpoint. */
export function CatalogProductRow({ product, onOpen }: { product: Product; onOpen: () => void }) {
  const compact = useScreenSize() !== 'laptop';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`View variants for ${product.name}`}
      onPress={onOpen}
      className={
        compact
          ? 'mb-1.5 min-h-11 justify-center gap-0.5 rounded-lg border border-border bg-card px-3 py-2 active:opacity-80'
          : 'mb-2 min-h-16 justify-center gap-1 rounded-lg border border-border bg-card p-3 active:opacity-80'
      }
    >
      <Text variant="title" numberOfLines={compact ? 1 : 2}>
        {product.name}
      </Text>
      {compact ? (
        <View className="flex-row items-center justify-between gap-2">
          <Text className="min-w-0 flex-1 text-muted-foreground" numberOfLines={1}>
            {product.category ?? ''}
          </Text>
          <Text className="shrink-0 text-primary">View variants</Text>
        </View>
      ) : (
        <>
          {product.category ? (
            <Text className="text-muted-foreground" numberOfLines={1}>
              {product.category}
            </Text>
          ) : null}
          {product.description ? (
            <Text className="text-muted-foreground" numberOfLines={2}>
              {product.description}
            </Text>
          ) : null}
          <Text className="text-primary">View variants</Text>
        </>
      )}
    </Pressable>
  );
}

/** Renders each labeled value directly from the API; the compact form sits label and value on one line. */
function StockCell({ label, value, compact }: { label: string; value: number; compact: boolean }) {
  if (compact)
    return (
      <View className="flex-row items-baseline gap-1">
        <Text className="text-muted-foreground" variant="caption">
          {label}
        </Text>
        <Text variant="label">{value}</Text>
      </View>
    );
  return (
    <View className="min-w-20 flex-1 gap-1">
      <Text className="text-muted-foreground" variant="label">
        {label}
      </Text>
      <Text variant="title">{value}</Text>
    </View>
  );
}

/** Stock figures reflect the server snapshot, not a client-calculated availability. Below the laptop breakpoint the row is compact and omits the SKU. */
export function CatalogVariantRow({ variant }: { variant: Variant }) {
  const compact = useScreenSize() !== 'laptop';
  const price = formatCatalogPrice(variant.currency, variant.salePriceMinor);
  if (compact)
    return (
      <View className="mb-1.5 gap-1 rounded-lg border border-border bg-card px-3 py-2">
        <View className="flex-row items-baseline justify-between gap-2">
          <Text variant="title" className="min-w-0 flex-1" numberOfLines={1}>
            {variant.productName}
          </Text>
          <Text className="shrink-0">{price}</Text>
        </View>
        <Text numberOfLines={1}>{variant.label || 'Default variant'}</Text>
        <View className="flex-row flex-wrap gap-x-3 gap-y-0.5">
          <StockCell compact label="Available" value={variant.available} />
          <StockCell compact label="On hand" value={variant.onHand} />
          <StockCell compact label="Reserved" value={variant.reserved} />
        </View>
      </View>
    );
  return (
    <View className="mb-2 gap-3 rounded-lg border border-border bg-card p-3 lg:flex-row lg:items-center">
      <View className="min-w-0 flex-1 gap-1">
        <Text variant="title" numberOfLines={2}>
          {variant.productName}
        </Text>
        <Text numberOfLines={2}>{variant.label || 'Default variant'}</Text>
        <Text className="text-muted-foreground" numberOfLines={1}>
          {variant.sku ? `SKU: ${variant.sku}` : 'No SKU'}
        </Text>
        <Text>{price}</Text>
      </View>
      <View className="flex-row flex-wrap gap-3 lg:w-80">
        <StockCell compact={false} label="Available" value={variant.available} />
        <StockCell compact={false} label="On hand" value={variant.onHand} />
        <StockCell compact={false} label="Reserved" value={variant.reserved} />
      </View>
    </View>
  );
}
