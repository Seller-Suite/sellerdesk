import { Button } from '@repo/ui';
import { View } from 'react-native';

import { CatalogVariantRow, type Variant } from '../catalogRows';
import { VARIANT_STOCK_LINK_LABELS } from './constants';
import { describeVariantStockTarget, toVariantStockTarget } from './utils';

/**
 * The existing read-only variant row plus a link to that variant's stock history. Without `onOpen` it is the
 * unchanged row, so a retired or unauthorized scope shows no action at all.
 */
export function VariantStockLinkedRow({
  variant,
  onOpen,
}: {
  variant: Variant;
  onOpen?: () => void;
}) {
  return (
    <View>
      <CatalogVariantRow variant={variant} />
      {onOpen ? (
        <View className="mb-3 items-start">
          <Button
            label={VARIANT_STOCK_LINK_LABELS.open}
            accessibilityLabel={`${VARIANT_STOCK_LINK_LABELS.open}: ${describeVariantStockTarget(toVariantStockTarget(variant))}`}
            variant="secondary"
            onPress={onOpen}
          />
        </View>
      ) : null}
    </View>
  );
}
