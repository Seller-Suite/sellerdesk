import { createScopedApiClient, getActorBoundReturnPosition, useApiClient } from '@repo/api-client';
import type { ReturnPositionResponse } from '@repo/contracts';
import { Box, Button, Text } from '@repo/ui';
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';

import type { OrderTarget } from '../api/orderRequests';
import { RETURN_POSITION_STRINGS } from '../constants';
import type { OrderDetailReadProof } from '../hooks/useOrderDetail';
import { useOrderDirectoryOpening } from '../hooks/ledgerRecovery';
import type { OrderDetailView } from '../types';
import { isAccessLostError } from '../utils';

type Snapshot =
  | { status: 'loading' | 'error' | 'unavailable'; proof: OrderDetailReadProof; retry?: () => void }
  | {
      status: 'ready';
      proof: OrderDetailReadProof;
      position: ReturnPositionResponse;
      refresh: () => void;
    };
const neverCurrent = () => false;
const empty = () => null;

function createSnapshotSource() {
  let value: Snapshot | null = null;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => value,
    subscribe(callback: () => void) {
      listeners.add(callback);
      return () => {
        listeners.delete(callback);
      };
    },
    publish(next: Snapshot | null) {
      value = next;
      listeners.forEach((callback) => callback());
    },
  };
}

/** No figures from a different order/version/state or unsealed line projection. A trusted
 * deducted ledger has complete exact shipment quantities; untrusted rows never carry figures. */
function matchesOrder(order: OrderDetailView, position: ReturnPositionResponse) {
  if (
    position.orderId !== order.id ||
    position.orderVersion !== order.version ||
    position.status !== order.status ||
    position.fulfilmentStatus !== order.fulfilmentStatus ||
    position.returnStatus !== order.returnStatus ||
    position.lines.length !== order.items.length
  )
    return false;
  const items = new Map(order.items.map((item) => [item.lineId, item.quantity]));
  if (items.size !== order.items.length) return false;
  for (const line of position.lines) {
    if (items.get(line.orderItemId) !== line.orderedQuantity) return false;
    items.delete(line.orderItemId);
    if (position.ledger === 'deducted') {
      if (
        line.deductedQuantity !== line.orderedQuantity ||
        (line.restockedQuantity !== null && line.restockedQuantity > line.deductedQuantity)
      )
        return false;
    } else if (line.deductedQuantity !== 0 || line.restockedQuantity !== null) return false;
  }
  return (
    items.size === 0 &&
    position.restockOpen ===
      (position.ledger === 'deducted' &&
        position.returnStatus === 'received' &&
        position.lines.some((line) => line.deductedQuantity > 0 && line.restockedQuantity === null))
  );
}

/** Actual canonical read-only child. No legacy query cache or mutation hook is mounted.
 * It captures the exact settled parent proof, exact member and existing root-scoped client;
 * each retained read/retry is retired synchronously when that proof changes. */
export function ReadOnlyReturnPosition({
  order,
  target,
  proof,
}: {
  order: OrderDetailView;
  target: OrderTarget;
  proof: OrderDetailReadProof;
}) {
  const client = useApiClient();
  const opening = useOrderDirectoryOpening();
  const [source] = useState(createSnapshotSource);
  const state = useSyncExternalStore(source.subscribe, source.getSnapshot, empty);
  const current = useSyncExternalStore(proof.subscribe, proof.isCurrent, neverCurrent);
  const active = useRef<object | null>(null);
  const { workspaceId, userId, orderId, permissions } = target;
  const permissionKey = [...permissions].sort().join(',');
  useLayoutEffect(() => {
    if (
      !opening ||
      !opening.isCurrent() ||
      !proof.isCurrent() ||
      !permissions.includes('orders.read') ||
      order.id !== orderId
    )
      return;
    const boundOpening = opening;
    const registration = {};
    active.current = registration;
    let flight: AbortController | null = null;
    const isLive = () =>
      active.current === registration && proof.isCurrent() && boundOpening.isCurrent();
    function read() {
      if (!isLive() || flight) return;
      const request = new AbortController();
      flight = request;
      const readCurrent = () => isLive() && flight === request && !request.signal.aborted;
      const scopedClient = createScopedApiClient(client, readCurrent);
      if (!scopedClient) {
        flight = null;
        if (isLive()) source.publish({ proof, status: 'unavailable' });
        return;
      }
      source.publish({ proof, status: 'loading' });
      // No body or credential may dispatch while the child or parent proof has retired.
      void getActorBoundReturnPosition(
        scopedClient,
        { workspaceId, orderId, userId, memberId: boundOpening.memberId },
        { signal: request.signal, isCurrent: readCurrent }
      )
        .then(
          (position) => {
            if (!readCurrent()) return;
            if (!matchesOrder(order, position)) {
              showError();
              return;
            }
            const ready: Snapshot = {
              proof,
              status: 'ready',
              position,
              refresh: () => {
                if (isLive() && source.getSnapshot() === ready && !flight) read();
              },
            };
            source.publish(ready);
          },
          (error: unknown) => {
            // Only concrete access refusals can outlive a private request opening. The
            // captured directory registry belongs to the original same-auth visit, never
            // a replacement member or target.
            if (isAccessLostError(error)) boundOpening.reportRefusal(target, error);
            if (readCurrent()) showError();
          }
        )
        .finally(() => {
          if (flight === request) flight = null;
        });
      function showError() {
        const failure: Snapshot = {
          proof,
          status: 'error',
          retry: () => {
            if (isLive() && source.getSnapshot() === failure && !flight) read();
          },
        };
        source.publish(failure);
      }
    }
    read();
    const cancel = proof.subscribe(() => {
      if (!isLive()) {
        flight?.abort();
        source.publish(null);
      }
    });
    return () => {
      if (active.current === registration) active.current = null;
      flight?.abort();
      cancel();
      source.publish(null);
    };
    // Exact proof owns the immutable selected detail and permission snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, opening, order, proof, source, workspaceId, userId, orderId, permissionKey]);

  if (!current || !opening?.isCurrent() || !proof.isCurrent()) return null;
  const snapshot = state?.proof === proof ? state : null;
  if (!snapshot || snapshot.status === 'loading')
    return (
      <Text testID="return-stock-loading" variant="caption">
        {RETURN_POSITION_STRINGS.loading}
      </Text>
    );
  if (snapshot.status === 'unavailable')
    return (
      <Text testID="return-stock-unavailable" variant="caption">
        {RETURN_POSITION_STRINGS.unavailable}
      </Text>
    );
  if (snapshot.status === 'error')
    return (
      <Box className="gap-2" testID="return-stock-error">
        <Text variant="caption">{RETURN_POSITION_STRINGS.unavailable}</Text>
        {snapshot.retry ? (
          <Button
            label="Retry stock record"
            onPress={snapshot.retry}
            variant="secondary"
            size="sm"
          />
        ) : null}
      </Box>
    );
  if (snapshot.status !== 'ready') return null;
  const position = snapshot.position;
  return (
    <Box className="gap-2 border-t border-border pt-3" testID="return-stock-read-only">
      <Text accessibilityRole="header" variant="label">
        {RETURN_POSITION_STRINGS.heading}
      </Text>
      {position.ledger === 'inconsistent' ? (
        <Text testID="return-stock-note" variant="caption">
          {RETURN_POSITION_STRINGS.inconsistent}
        </Text>
      ) : (
        position.lines.map((line) => (
          <Box
            className="flex-row flex-wrap items-center justify-between gap-2"
            key={line.orderItemId}
            testID={`return-stock-line-${line.orderItemId}`}
          >
            <Text className="min-w-0 shrink text-foreground" variant="body">
              {order.items.find((item) => item.lineId === line.orderItemId)?.productName}
            </Text>
            <Text className="shrink text-right text-muted-foreground" variant="caption">
              {RETURN_POSITION_STRINGS.shippedLabel} {line.deductedQuantity} ·{' '}
              {line.deductedQuantity === 0
                ? RETURN_POSITION_STRINGS.notShipped
                : line.restockedQuantity === null
                  ? RETURN_POSITION_STRINGS.notRestocked
                  : RETURN_POSITION_STRINGS.restockedOf(
                      line.restockedQuantity,
                      line.deductedQuantity
                    )}
            </Text>
          </Box>
        ))
      )}
      <Button
        label="Refresh stock record"
        onPress={snapshot.refresh}
        size="sm"
        variant="secondary"
      />
      <Text variant="caption">
        This stock record is read-only. Restocking is not available in this view.
      </Text>
    </Box>
  );
}
