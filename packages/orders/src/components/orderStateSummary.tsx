import { Box, Text } from '@repo/ui';
import type { PublicOrder } from '@repo/contracts';

import {
  FULFILMENT_STATUS_LABELS,
  ORDER_DETAIL_STRINGS,
  ORDER_STATUS_LABELS,
  RETURN_STATUS_LABELS,
} from '../constants';
import { formatOrderDate } from '../utils';

import { KeyValueRow } from './keyValueRow';
import { SectionCard } from './sectionCard';

/**
 * The current state and the two timestamps the order carries. It is a summary, not an audit log: the
 * API has no order history yet, so no past event is invented here.
 */
export function OrderStateSummary({
  order,
}: {
  order: Pick<
    PublicOrder,
    'status' | 'fulfilmentStatus' | 'returnStatus' | 'createdAt' | 'updatedAt'
  >;
}) {
  return (
    <SectionCard heading={ORDER_DETAIL_STRINGS.statusSummaryHeading} testID="order-state-summary">
      <Text className="text-muted-foreground" variant="caption">
        {ORDER_DETAIL_STRINGS.statusSummaryNote}
      </Text>
      <Box className="gap-2">
        <KeyValueRow label="Placed" value={formatOrderDate(order.createdAt)} />
        <KeyValueRow label="Last changed" value={formatOrderDate(order.updatedAt)} />
        <KeyValueRow label="Order" value={ORDER_STATUS_LABELS[order.status]} />
        <KeyValueRow label="Fulfilment" value={FULFILMENT_STATUS_LABELS[order.fulfilmentStatus]} />
        <KeyValueRow label="Return" value={RETURN_STATUS_LABELS[order.returnStatus]} />
      </Box>
      <Text className="text-muted-foreground" variant="caption">
        {ORDER_DETAIL_STRINGS.trackingNote}
      </Text>
    </SectionCard>
  );
}
