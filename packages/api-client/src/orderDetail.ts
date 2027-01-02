import { compatibleOrderDetailResponseSchema, type OrderDetail } from '@repo/contracts';

import type { ApiClient } from './client';
import { ApiError, toApiError } from './errors';

/** The workspace and order a request is scoped to; the server re-checks both, so they are never trusted client-side. */
export type OrderScope = {
  workspaceId: string;
  orderId: string;
};

/** Optional cancellation signal for a read or a request that may be abandoned. */
export type OrderRequestOptions = {
  signal?: AbortSignal;
};

/** Reads one order with its payment summary; a non-success response throws an ApiError. */
export async function getOrderDetail(
  client: ApiClient,
  scope: OrderScope,
  { signal, isCurrent = () => true }: OrderRequestOptions & { isCurrent?: () => boolean } = {}
): Promise<OrderDetail> {
  const current = () => !signal?.aborted && isCurrent();
  const retire = () => {
    const error = new Error('Request aborted');
    error.name = 'AbortError';
    return error;
  };
  if (!current()) throw retire();
  const response = await client.api.workspaces[':workspaceId'].orders[':orderId'].$get(
    { param: scope },
    { init: { signal, cache: 'no-store' } }
  );
  if (!current()) {
    if ([401, 403, 404].includes(response.status))
      throw new ApiError(response.status, 'unknown_error', 'Request failed');
    throw retire();
  }
  if (!response.ok) {
    const error = await toApiError(response);
    if (!current()) {
      if ([401, 403, 404].includes(response.status))
        throw new ApiError(response.status, 'unknown_error', 'Request failed');
      throw retire();
    }
    throw error;
  }
  const body = await response.json();
  if (!current()) throw retire();
  const order = compatibleOrderDetailResponseSchema.parse(body).order;
  if (order.id.toLowerCase() !== scope.orderId.toLowerCase())
    throw new ApiError(502, 'response_order_mismatch', 'Unexpected order detail response.');
  return order;
}
