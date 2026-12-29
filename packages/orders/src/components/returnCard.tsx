import { Box, Text } from '@repo/ui';
import type { Permission } from '@repo/contracts';

import type { OrderTarget } from '../api/orderRequests';
import { canRestockReturn, hasPermission } from '../actionRules';
import { ORDER_DETAIL_STRINGS, RESTOCK_PERMISSION, RETURN_STATUS_LABELS } from '../constants';
import type { OrderDetailView } from '../types';

import { KeyValueRow } from './keyValueRow';
import { RestockReturnForm } from './restockReturnForm';
import { SectionCard } from './sectionCard';

export type ReturnCardProps = {
  order: OrderDetailView;
  target: OrderTarget;
  permissions: readonly Permission[];
};

/**
 * The return status and, once a return is received, the inspected restock. The return steps themselves
 * are offered by the order steps panel, so each step is decided in one place.
 */
export function ReturnCard({ order, target, permissions }: ReturnCardProps) {
  const restockable = canRestockReturn(order);

  return (
    <SectionCard heading={ORDER_DETAIL_STRINGS.returnHeading} testID="order-return">
      <KeyValueRow
        label="Status"
        testID="return-status"
        value={RETURN_STATUS_LABELS[order.returnStatus]}
      />
      <Text className="text-muted-foreground" variant="caption">
        {ORDER_DETAIL_STRINGS.returnStatusNote}
      </Text>
      {restockable ? (
        <RestockReturnForm
          order={order}
          permitted={hasPermission(permissions, RESTOCK_PERMISSION)}
          target={target}
        />
      ) : (
        <Box>
          <Text className="text-muted-foreground" variant="caption">
            {ORDER_DETAIL_STRINGS.noRestockNote}
          </Text>
        </Box>
      )}
    </SectionCard>
  );
}
