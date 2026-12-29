import { Box, Text } from '@repo/ui';
import type { PublicOrder } from '@repo/contracts';

import { ORDER_DETAIL_STRINGS } from '../constants';
import { formatMinorAmount } from '../utils';

import { SectionCard } from './sectionCard';

/** The line snapshots of the order: name, variant, SKU, quantity and each line's amounts as the order recorded them. */
export function OrderItemsCard({ items }: { items: PublicOrder['items'] }) {
  return (
    <SectionCard heading={ORDER_DETAIL_STRINGS.itemsHeading} testID="order-items">
      {items.map((item) => (
        <Box key={item.lineId} className="gap-1 border-t border-border pt-3" testID="order-item">
          <Text className="text-foreground" variant="title">
            {item.productName}
          </Text>
          {item.variantLabel || item.sku ? (
            <Text className="text-muted-foreground" variant="caption">
              {[item.variantLabel, item.sku].filter(Boolean).join(' · ')}
            </Text>
          ) : null}
          <Box className="flex-row flex-wrap items-center justify-between gap-2">
            <Text className="text-muted-foreground" variant="body">
              {`${item.quantity} × ${formatMinorAmount(item.unitPriceMinor)}`}
            </Text>
            <Text className="text-foreground" variant="title">
              {formatMinorAmount(item.totalMinor)}
            </Text>
          </Box>
          {item.discountMinor > 0 ? (
            <Text className="text-muted-foreground" variant="caption">
              {`Discount ${formatMinorAmount(item.discountMinor)} · Tax ${formatMinorAmount(item.taxMinor)}`}
            </Text>
          ) : null}
        </Box>
      ))}
    </SectionCard>
  );
}
