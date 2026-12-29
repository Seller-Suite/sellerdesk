import { Box } from '@repo/ui';
import type { PublicOrder } from '@repo/contracts';

import { ORDER_DETAIL_STRINGS } from '../constants';
import { formatMinorAmount } from '../utils';

import { KeyValueRow } from './keyValueRow';
import { SectionCard } from './sectionCard';

/** The order totals as the server computed them; the screen never recalculates them. */
export function OrderTotalsCard({ totals }: { totals: PublicOrder['totals'] }) {
  return (
    <SectionCard heading={ORDER_DETAIL_STRINGS.totalsHeading} testID="order-totals">
      <Box className="gap-2">
        <KeyValueRow
          label={ORDER_DETAIL_STRINGS.subtotalLabel}
          value={formatMinorAmount(totals.subtotalMinor)}
        />
        <KeyValueRow
          label={ORDER_DETAIL_STRINGS.discountLabel}
          value={formatMinorAmount(totals.discountMinor)}
        />
        <KeyValueRow
          label={ORDER_DETAIL_STRINGS.taxLabel}
          value={formatMinorAmount(totals.taxMinor)}
        />
        <KeyValueRow
          label={ORDER_DETAIL_STRINGS.shippingLabel}
          value={formatMinorAmount(totals.shippingMinor)}
        />
        <KeyValueRow
          emphasis
          label={ORDER_DETAIL_STRINGS.totalLabel}
          testID="order-total"
          value={formatMinorAmount(totals.totalMinor)}
        />
      </Box>
    </SectionCard>
  );
}
