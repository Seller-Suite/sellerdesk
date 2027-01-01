import {
  createProductInputSchema,
  labelForVariant,
  salePriceForVariant,
  type CreateVariantInput,
  type OrderCurrency,
} from '@repo/contracts';
import { Button, Text, useScreenSize } from '@repo/ui';
import { View } from 'react-native';

import { formatCatalogPrice } from '../utils';
import type { CreateProductBody } from '../productDraft/types';
import { PRODUCT_REVIEW_LABELS } from './constants';

/** Describes a variant's discount the way the seller entered it, or null when there is none. */
function describeDiscount(variant: CreateVariantInput, currency: OrderCurrency): string | null {
  if (!variant.discount) return null;
  return variant.discount.kind === 'flat'
    ? formatCatalogPrice(currency, variant.discount.amountMinor)
    : `${variant.discount.basisPoints / 100}%`;
}

/** The default variant has no label; show a stable name so a row is never blank. */
function variantName(variant: CreateVariantInput): string {
  return labelForVariant(variant) ?? PRODUCT_REVIEW_LABELS.defaultVariant;
}

/**
 * Read-only confirmation of the exact request that will be sent. Desktop shows the operations table with
 * SKU and discount; mobile shows compact item rows without SKU. The server sets the final price and every
 * new variant starts with no stock, so no stock figure is shown or implied.
 */
export function ProductReview({
  body,
  currency,
  disabled,
  onEdit,
  onConfirm,
}: {
  body: CreateProductBody;
  currency: OrderCurrency;
  disabled: boolean;
  onEdit: () => void;
  onConfirm: () => void;
}) {
  const compact = useScreenSize() !== 'laptop';
  const parsed = createProductInputSchema.safeParse(body);
  if (!parsed.success) {
    return (
      <View className="gap-3">
        <Text accessibilityRole="alert">{PRODUCT_REVIEW_LABELS.invalid}</Text>
        <Button label={PRODUCT_REVIEW_LABELS.edit} variant="secondary" onPress={onEdit} />
      </View>
    );
  }
  const product = parsed.data;
  return (
    <View className="gap-4" accessibilityLabel={PRODUCT_REVIEW_LABELS.region}>
      <Text accessibilityRole="header" variant="title">
        {PRODUCT_REVIEW_LABELS.title}
      </Text>
      <View className="gap-1 rounded-lg border border-border bg-card p-3">
        <Text variant="title">{product.name}</Text>
        {product.category ? (
          <Text className="text-muted-foreground">{product.category}</Text>
        ) : null}
        {product.description ? <Text>{product.description}</Text> : null}
      </View>
      {compact ? (
        <View className="gap-1.5">
          {product.variants.map((variant, index) => (
            <View
              key={index}
              className="min-h-11 flex-row items-center justify-between gap-3 rounded-lg border border-border bg-card px-3 py-2"
            >
              <Text numberOfLines={1} className="flex-1">
                {variantName(variant)}
              </Text>
              <Text>{formatCatalogPrice(currency, salePriceForVariant(variant))}</Text>
            </View>
          ))}
        </View>
      ) : (
        <View accessibilityRole="list" className="overflow-hidden rounded-lg border border-border">
          <View className="flex-row gap-3 bg-muted px-3 py-2">
            {PRODUCT_REVIEW_LABELS.columns.map((column) => (
              <Text key={column} variant="label" className="flex-1">
                {column}
              </Text>
            ))}
          </View>
          {product.variants.map((variant, index) => (
            <View key={index} className="flex-row gap-3 border-t border-border bg-card px-3 py-2">
              <Text className="flex-1">{variantName(variant)}</Text>
              <Text className="flex-1">{variant.sku ?? PRODUCT_REVIEW_LABELS.none}</Text>
              <Text className="flex-1">
                {variant.regularPriceMinor === undefined
                  ? PRODUCT_REVIEW_LABELS.none
                  : formatCatalogPrice(currency, variant.regularPriceMinor)}
              </Text>
              <Text className="flex-1">
                {describeDiscount(variant, currency) ?? PRODUCT_REVIEW_LABELS.none}
              </Text>
              <Text className="flex-1">
                {formatCatalogPrice(currency, salePriceForVariant(variant))}
              </Text>
            </View>
          ))}
        </View>
      )}
      <Text className="text-muted-foreground" variant="bodyCompact">
        {PRODUCT_REVIEW_LABELS.note}
      </Text>
      <View className="flex-row flex-wrap justify-end gap-2">
        <Button
          label={PRODUCT_REVIEW_LABELS.edit}
          variant="secondary"
          disabled={disabled}
          onPress={onEdit}
        />
        <Button
          label={PRODUCT_REVIEW_LABELS.confirm}
          disabled={disabled}
          loading={disabled}
          onPress={onConfirm}
        />
      </View>
    </View>
  );
}
