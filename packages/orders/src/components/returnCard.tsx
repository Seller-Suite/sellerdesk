import type { ApiError } from '@repo/api-client';
import { Text } from '@repo/ui';
import type { ReactNode } from 'react';
import type { Permission } from '@repo/contracts';

import type { OrderTarget } from '../api/orderRequests';
import { ORDER_DETAIL_STRINGS, RETURN_POSITION_STRINGS, RETURN_STATUS_LABELS } from '../constants';
import type { OrderDetailView } from '../types';

import { KeyValueRow } from './keyValueRow';
import { ReturnStockRecord } from './returnStockRecord';
import { SectionCard } from './sectionCard';

export type ReturnCardProps = {
  order: OrderDetailView;
  target: OrderTarget;
  permissions: readonly Permission[];
  /** Called once when the server refuses the stock record read, so the whole order detail can lock down. */
  onAccessLost?: (error: ApiError) => void;
  /**
   * True only where a host has vouched for the session, user, workspace and client agreeing with each other.
   * Left false (the default) the card reads no stock record and offers no restock, and says so.
   */
  stockRecordEnabled?: boolean;
  /** Canonical actor-bound read-only child, never mounts a writer. */
  readOnlyPosition?: ReactNode;
};

/**
 * The return status, the return-to-origin note and, once a return exists, the server's stock record with the
 * inspected restock. The return steps themselves are offered by the order steps panel, so each step is decided
 * in one place. Returns and restocks never refund money, and the card says so.
 */
export function ReturnCard({
  order,
  target,
  permissions,
  onAccessLost,
  stockRecordEnabled = false,
  readOnlyPosition,
}: ReturnCardProps) {
  const hasReturn = order.returnStatus !== 'none';

  return (
    <SectionCard heading={ORDER_DETAIL_STRINGS.returnHeading} testID="order-return">
      <KeyValueRow
        label="Status"
        testID="return-status"
        value={RETURN_STATUS_LABELS[order.returnStatus]}
      />
      {order.fulfilmentStatus === 'rto' ? (
        <Text className="text-muted-foreground" testID="return-rto-note" variant="caption">
          {RETURN_POSITION_STRINGS.rtoNote}
        </Text>
      ) : null}
      <Text className="text-muted-foreground" variant="caption">
        {ORDER_DETAIL_STRINGS.returnStatusNote}
      </Text>
      {hasReturn && readOnlyPosition !== undefined ? (
        readOnlyPosition
      ) : hasReturn && !stockRecordEnabled ? (
        <Text
          className="text-muted-foreground"
          testID="return-stock-not-available"
          variant="caption"
        >
          {RETURN_POSITION_STRINGS.notAvailableHere}
        </Text>
      ) : hasReturn ? (
        <ReturnStockRecord
          onAccessLost={onAccessLost}
          order={order}
          permissions={permissions}
          target={target}
        />
      ) : (
        <Text className="text-muted-foreground" variant="caption">
          {ORDER_DETAIL_STRINGS.noRestockNote}
        </Text>
      )}
      <Text className="text-muted-foreground" testID="return-no-refund-note" variant="caption">
        {RETURN_POSITION_STRINGS.noRefundNote}
      </Text>
    </SectionCard>
  );
}
