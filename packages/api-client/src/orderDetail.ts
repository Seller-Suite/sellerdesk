import { compatibleOrderDetailResponseSchema, type OrderDetail } from '@repo/contracts';

import type { ApiClient } from './client';
import { toApiError } from './errors';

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
  { signal }: OrderRequestOptions = {}
): Promise<OrderDetail> {
  const response = await client.api.workspaces[':workspaceId'].orders[':orderId'].$get(
    { param: scope },
    { init: { signal } }
  );
  if (!response.ok) {
    throw await toApiError(response);
  }
  return compatibleOrderDetailResponseSchema.parse(await response.json()).order;
}
