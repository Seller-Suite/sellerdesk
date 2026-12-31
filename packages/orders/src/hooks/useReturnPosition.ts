import { getReturnPosition, useApiClient, type ApiError } from '@repo/api-client';
import type { ReturnPositionResponse } from '@repo/contracts';
import { onlineManager, useQuery } from '@tanstack/react-query';
import { useCallback } from 'react';

import type { OrderTarget } from '../api/orderRequests';
import {
  buildOrderScopeKey,
  canReadOrders,
  isAccessLostError,
  isOrderTargetComplete,
} from '../utils';

import { returnPositionQueryKey } from './orderQueryKeys';
import { useAccessVisit } from './useAccessVisit';

/** What the return position read hands to the card: the position only while the server confirms it. */
export type ReturnPositionRead = {
  /** The last position the server confirmed; hidden for good once a refusal was latched. */
  data: ReturnPositionResponse | undefined;
  error: unknown;
  /** True until the first answer arrives. */
  isPending: boolean;
  /** True while the position is not settled: a read in flight (the first or any refresh) or one paused waiting for a connection. */
  isFetching: boolean;
  isError: boolean;
  /** True once the server refused the read with 401, 403 or 404 (latched), or the member may not read orders at all. */
  isAccessLost: boolean;
  /** Reads the position again; a handler kept from an earlier render does nothing once the visit retired, latched or changed scope. */
  refetch: () => void;
  /** Reads the position again and resolves with it, or null when the device is offline (nothing is queued), the read failed or the visit is no longer current. */
  refetchVerified: () => Promise<ReturnPositionResponse | null>;
  /** Live check: true only while this visit is mounted, unrefused and still in the scope it was created for. */
  isCurrent: () => boolean;
};

/** Raised inside a read that is dropped because its visit retired, was refused or changed scope; nothing was sent or kept. */
class ReturnPositionReadRetiredError extends Error {
  constructor() {
    super('return_position_read_retired');
    this.name = 'ReturnPositionReadRetiredError';
  }
}

/**
 * Reads one order's return and restock position, fail closed. The key holds the user, workspace, role and
 * order, so an answer fetched under one scope is never read under another. Nothing is requested for an
 * incomplete target or a member without orders.read, and the answer is dropped as soon as it is unused. A
 * refusal (401, 403, 404) is latched for the visit and handed to `onAccessLost`, the same way the payment
 * history hands its refusal to the order detail: no later error or success brings the position back, and a
 * refusal that arrives after the visit retired is ignored. The read runs only while online and a paused read
 * counts as unsettled, so nothing waits for a connection and then resumes into a confirmation. Every request checks the visit live just before it
 * is sent and again when the answer arrives, so a retained retry or a late answer from a retired or refused
 * visit sends and keeps nothing.
 */
export function useReturnPosition(
  target: OrderTarget,
  onAccessLost?: (error: ApiError) => void
): ReturnPositionRead {
  const client = useApiClient();
  const { workspaceId, orderId } = target;
  const scopeKey = buildOrderScopeKey(target);
  const mayRead = isOrderTargetComplete(target) && canReadOrders(target.permissions);
  const visit = useAccessVisit(scopeKey, onAccessLost);
  const { isCurrent: isVisitCurrent } = visit;

  const query = useQuery({
    queryKey: returnPositionQueryKey(target),
    queryFn: async ({ signal }) => {
      if (!isVisitCurrent(scopeKey)) throw new ReturnPositionReadRetiredError();
      let position: ReturnPositionResponse;
      try {
        position = await getReturnPosition(client, { workspaceId, orderId }, { signal });
      } catch (error) {
        // The scope this read was sent under is the one the refusal belongs to.
        if (isAccessLostError(error)) visit.refuse(error, scopeKey);
        throw error;
      }
      if (!isVisitCurrent(scopeKey)) throw new ReturnPositionReadRetiredError();
      return position;
    },
    enabled: mayRead && visit.refusal === null,
    gcTime: 0,
    staleTime: 0,
    retry: false,
    // Explicit: a read starts only while online and otherwise pauses (shown as unsettled), never retried into a later action.
    networkMode: 'online',
  });
  const lost = !mayRead || visit.refusal !== null;

  const { refetch } = query;
  const isCurrent = useCallback(
    () => mayRead && isVisitCurrent(scopeKey),
    [mayRead, isVisitCurrent, scopeKey]
  );
  const refetchVerified = useCallback(async (): Promise<ReturnPositionResponse | null> => {
    // Offline, a refetch would pause and resume on reconnect with nobody asking for it; fail now instead.
    if (!isCurrent() || !onlineManager.isOnline()) return null;
    const result = await refetch({ cancelRefetch: true });
    if (!isCurrent()) return null;
    return result.isError || !result.data ? null : result.data;
  }, [isCurrent, refetch]);
  const retry = useCallback(() => {
    if (isCurrent()) void refetch();
  }, [isCurrent, refetch]);

  return {
    data: lost ? undefined : query.data,
    error: query.error,
    isPending: !lost && query.isPending,
    isFetching: !lost && query.fetchStatus !== 'idle',
    isError: !lost && query.isError,
    isAccessLost: lost,
    refetch: retry,
    refetchVerified,
    isCurrent,
  };
}
