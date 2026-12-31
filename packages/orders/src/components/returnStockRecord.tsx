import { Box, Button, Text } from '@repo/ui';
import type { ApiError } from '@repo/api-client';
import type { Permission, ReturnPositionLine, ReturnPositionResponse } from '@repo/contracts';
import { useLayoutEffect, useRef } from 'react';

import type { OrderTarget } from '../api/orderRequests';
import { hasPermission } from '../actionRules';
import { ORDER_DETAIL_STRINGS, RESTOCK_PERMISSION, RETURN_POSITION_STRINGS } from '../constants';
import { useRestockReturn } from '../hooks/useRestockReturn';
import { useReturnPosition } from '../hooks/useReturnPosition';
import type { OrderDetailView } from '../types';
import {
  checkRestockPrecondition,
  isReturnPositionCurrent,
  listRestockableLines,
  toOrderErrorView,
} from '../utils';

import { OrderNotice } from './orderNotice';
import { RestockOutcome } from './restockOutcome';
import {
  RestockReturnForm,
  type RestockConfirmOutcome,
  type ReviewedRestock,
} from './restockReturnForm';

export type ReturnStockRecordProps = {
  order: OrderDetailView;
  target: OrderTarget;
  permissions: readonly Permission[];
  /** Called once when the server refuses the position read (401, 403 or 404), so the whole order detail can lock down. */
  onAccessLost?: (error: ApiError) => void;
};

/** What one line's record says, in plain words: nothing shipped, shipped with no restock, or how many went back. */
function describeLine(line: ReturnPositionLine): string {
  if (line.deductedQuantity === 0) {
    return RETURN_POSITION_STRINGS.notShipped;
  }
  return line.restockedQuantity === null
    ? RETURN_POSITION_STRINGS.notRestocked
    : RETURN_POSITION_STRINGS.restockedOf(line.restockedQuantity, line.deductedQuantity);
}

/** The one sentence that explains why no restock is open, chosen by the return status and the record, never by guesswork. */
function closedReasonNote(position: ReturnPositionResponse): string | null {
  if (position.ledger === 'inconsistent') {
    return RETURN_POSITION_STRINGS.inconsistent;
  }
  switch (position.returnStatus) {
    case 'received':
      return listRestockableLines(position.lines).length === 0
        ? RETURN_POSITION_STRINGS.allRestockedNote
        : null;
    case 'closed':
      return RETURN_POSITION_STRINGS.closedNote;
    case 'rejected':
      return RETURN_POSITION_STRINGS.rejectedNote;
    default:
      return ORDER_DETAIL_STRINGS.noRestockNote;
  }
}

/**
 * The server's stock record for a return: per line what shipped and what a restock put back, then the inspected
 * restock only while the server says one is open. Nothing is guessed. While the record is refreshing or its
 * refresh failed, its figures are hidden and the restock cannot be sent, because a restock changes the record
 * without changing the order version, so the version cannot prove the figures are current. Confirming verifies
 * the record afresh; the reviewed lines, their caps, the permission and the generation are checked again right
 * before the request, and a restock whose answer arrives after the visit ended touches nothing.
 */
export function ReturnStockRecord({
  order,
  target,
  permissions,
  onAccessLost,
}: ReturnStockRecordProps) {
  const position = useReturnPosition(target, onAccessLost);
  const permitted = hasPermission(permissions, RESTOCK_PERMISSION);
  const generation = `${order.id}:${order.version}:${order.returnStatus}:${permitted ? 'may' : 'may-not'}`;

  // What the dispatch-time checks read, always live: the latest order, permission and generation, the position
  // visit, the review being sent and the position verified for it.
  const live = useRef({
    active: false,
    order,
    permitted,
    generation,
    isPositionCurrent: position.isCurrent,
    dispatching: null as ReviewedRestock | null,
    verified: null as ReturnPositionResponse | null,
    inFlight: false,
  });
  useLayoutEffect(() => {
    live.current.order = order;
    live.current.permitted = permitted;
    live.current.generation = generation;
    live.current.isPositionCurrent = position.isCurrent;
  });
  useLayoutEffect(() => {
    const current = live.current;
    current.active = true;
    return () => {
      current.active = false;
      current.dispatching = null;
      current.verified = null;
    };
  }, []);

  const restock = useRestockReturn(target, {
    isLive: () => {
      const state = live.current;
      return (
        state.active &&
        state.isPositionCurrent() &&
        state.dispatching !== null &&
        state.dispatching.isLive() &&
        state.dispatching.generation === state.generation
      );
    },
    verifiedPosition: () => live.current.verified,
    check: (lines, proof) =>
      checkRestockPrecondition({
        position: proof,
        order: live.current.order,
        permitted: live.current.permitted,
        refreshing: false,
        reviewed: live.current.dispatching?.lines ?? [],
        sent: lines,
      }),
  });

  /** True while this record is mounted, its position visit is unrefused and the review is still the live one in this generation. */
  function isConfirmationCurrent(reviewed: ReviewedRestock): boolean {
    const state = live.current;
    return (
      state.active &&
      state.isPositionCurrent() &&
      reviewed.isLive() &&
      state.generation === reviewed.generation
    );
  }

  /** Verifies the record afresh, checks the review against it, and only then sends; every other outcome writes nothing. */
  async function confirmRestock(reviewed: ReviewedRestock): Promise<RestockConfirmOutcome> {
    if (!isConfirmationCurrent(reviewed)) return 'retired';
    if (live.current.inFlight || restock.isPending) return 'busy';
    live.current.inFlight = true;
    live.current.verified = null;
    let sent = false;
    try {
      const proof = await position.refetchVerified();
      // A visit that ended, a refusal, a replaced review or a generation that moved on sends nothing.
      if (!isConfirmationCurrent(reviewed)) return 'retired';
      if (!proof) return 'proofFailed';
      const reason = checkRestockPrecondition({
        position: proof,
        order: live.current.order,
        permitted: live.current.permitted,
        refreshing: false,
        reviewed: reviewed.lines,
        sent: reviewed.lines,
      });
      if (reason) return 'changed';
      live.current.verified = proof;
      live.current.dispatching = reviewed;
      sent = true;
      restock.mutate(
        reviewed.lines.map(({ orderItemId, quantity }) => ({ orderItemId, quantity })),
        {
          onSettled: () => {
            live.current.inFlight = false;
            live.current.verified = null;
            live.current.dispatching = null;
          },
        }
      );
      return 'sent';
    } finally {
      // Once sent, the request's own settlement frees the guard; a press before then is still refused.
      if (!sent) live.current.inFlight = false;
    }
  }

  const data = position.data;

  if (position.isAccessLost) {
    return (
      <Text className="text-muted-foreground" testID="return-stock-unavailable" variant="caption">
        {RETURN_POSITION_STRINGS.unavailable}
      </Text>
    );
  }
  if (!data) {
    return position.isError ? (
      <OrderNotice
        error={toOrderErrorView(position.error)}
        onRetry={position.refetch}
        testID="return-stock-error"
      />
    ) : (
      <Text className="text-muted-foreground" testID="return-stock-loading" variant="caption">
        {RETURN_POSITION_STRINGS.loading}
      </Text>
    );
  }
  if (!isReturnPositionCurrent(order, data)) {
    return (
      <Box className="gap-2" testID="return-stock-refreshing">
        <Text className="text-muted-foreground" variant="caption">
          {RETURN_POSITION_STRINGS.refreshing}
        </Text>
        <Button
          label={ORDER_DETAIL_STRINGS.reloadLabel}
          onPress={position.refetch}
          size="sm"
          variant="secondary"
        />
      </Box>
    );
  }

  // Stale figures are never shown: a refresh in flight or a failed one hides them and locks every write.
  const figuresHidden = position.isFetching || position.isError;
  const note = closedReasonNote(data);
  return (
    <Box className="gap-2 border-t border-border pt-3" testID="return-stock-record">
      <Text accessibilityRole="header" variant="label">
        {RETURN_POSITION_STRINGS.heading}
      </Text>
      {position.isError ? (
        <OrderNotice
          error={toOrderErrorView(position.error)}
          onRetry={position.refetch}
          testID="return-stock-error"
        />
      ) : null}
      {figuresHidden ? (
        <Text className="text-muted-foreground" testID="return-stock-hidden" variant="caption">
          {position.isFetching
            ? RETURN_POSITION_STRINGS.hiddenWhileRefreshing
            : RETURN_POSITION_STRINGS.unavailable}
        </Text>
      ) : (
        data.lines.map((line) => (
          <Box
            className="flex-row flex-wrap items-center justify-between gap-2"
            key={line.orderItemId}
            testID={`return-stock-line-${line.orderItemId}`}
          >
            <Text className="min-w-0 shrink text-foreground" variant="body">
              {order.items.find((item) => item.lineId === line.orderItemId)?.productName ??
                'Order line'}
            </Text>
            <Text className="shrink text-right text-muted-foreground" variant="caption">
              {RETURN_POSITION_STRINGS.shippedLabel} {line.deductedQuantity} · {describeLine(line)}
            </Text>
          </Box>
        ))
      )}
      <RestockOutcome restock={restock} />
      {note && !figuresHidden ? (
        <Text className="text-muted-foreground" testID="return-stock-note" variant="caption">
          {note}
        </Text>
      ) : null}
      {data.restockOpen ? (
        <>
          <Text className="text-muted-foreground" variant="caption">
            {RETURN_POSITION_STRINGS.closeFirstNote}
          </Text>
          <RestockReturnForm
            generation={generation}
            lines={data.lines}
            locked={figuresHidden}
            onConfirm={confirmRestock}
            order={order}
            permitted={permitted}
            restock={restock}
          />
        </>
      ) : null}
    </Box>
  );
}
