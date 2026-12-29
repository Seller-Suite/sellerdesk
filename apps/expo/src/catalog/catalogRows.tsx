import type { CatalogProductsPage, CatalogVariantsPage } from '@repo/api-client';
import { Text } from '@repo/ui';
import { Pressable, View } from 'react-native';

import { formatCatalogPrice } from './utils';

export type Product = CatalogProductsPage['items'][number];
export type Variant = CatalogVariantsPage['items'][number];

/** A compact product row. Aggregate stock is not available from this endpoint. */
export function CatalogProductRow({ product, onOpen }: { product: Product; onOpen: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`View variants for ${product.name}`}
      onPress={onOpen}
      className="mb-2 min-h-16 justify-center gap-1 rounded-lg border border-border bg-card p-3 active:opacity-80"
    >
      <Text variant="title" numberOfLines={2}>
        {product.name}
      </Text>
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
    </Pressable>
  );
}

/** Renders each labeled value directly from the API in a compact stock cell. */
function StockCell({ label, value }: { label: string; value: number }) {
  return (
    <View className="min-w-20 flex-1 gap-1">
      <Text className="text-muted-foreground" variant="label">
        {label}
      </Text>
      <Text variant="title">{value}</Text>
    </View>
  );
}

/** Stock figures reflect the server snapshot, not a client-calculated availability. */
export function CatalogVariantRow({ variant }: { variant: Variant }) {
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
        <Text>{formatCatalogPrice(variant.currency, variant.salePriceMinor)}</Text>
      </View>
      <View className="flex-row flex-wrap gap-3 lg:w-80">
        <StockCell label="Available" value={variant.available} />
        <StockCell label="On hand" value={variant.onHand} />
        <StockCell label="Reserved" value={variant.reserved} />
      </View>
    </View>
  );
}
