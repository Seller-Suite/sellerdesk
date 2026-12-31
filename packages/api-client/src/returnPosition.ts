import { returnPositionResponseSchema, type ReturnPositionResponse } from '@repo/contracts';

import type { ApiClient } from './client';
import { toApiError } from './errors';
import type { OrderRequestOptions, OrderScope } from './orderDetail';

/**
 * Reads the private return and restock position of one order from its own endpoint: the three independent
 * states and each line's deducted and restocked units. It is never cached, and a response that does not
 * match the contract throws instead of being shown.
 */
export async function getReturnPosition(
  client: ApiClient,
  scope: OrderScope,
  { signal }: OrderRequestOptions = {}
): Promise<ReturnPositionResponse> {
  const response = await client.api.workspaces[':workspaceId'].orders[':orderId'][
    'return-position'
  ].$get({ param: scope }, { init: { signal, cache: 'no-store' } });
  if (!response.ok) {
    throw await toApiError(response);
  }
  const position = returnPositionResponseSchema.parse(await response.json());
  // A position for another order is never shown as this one's.
  if (position.orderId.toLowerCase() !== scope.orderId.toLowerCase()) {
    throw new Error('return_position_order_mismatch');
  }
  return position;
}
