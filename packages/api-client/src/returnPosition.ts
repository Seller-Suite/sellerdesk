import {
  actorBoundReturnPositionRequestSchema,
  actorBoundReturnPositionResponseSchema,
  returnPositionResponseSchema,
  type ReturnPositionResponse,
} from '@repo/contracts';

import type { ApiClient } from './client';
import { ApiError, toApiError } from './errors';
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

/** Read-only body-bound request. This function must receive the actual private root-scoped client. */
export async function getActorBoundReturnPosition(
  client: ApiClient,
  scope: OrderScope & { memberId: string; userId: string },
  { signal, isCurrent }: OrderRequestOptions & { isCurrent: () => boolean }
): Promise<ReturnPositionResponse> {
  const live = () => !signal?.aborted && isCurrent();
  const retire = () => {
    const error = new Error('Request aborted');
    error.name = 'AbortError';
    return error;
  };
  if (!live()) throw retire();
  const json = actorBoundReturnPositionRequestSchema.parse({
    expectedMemberId: scope.memberId,
    expectedUserId: scope.userId,
  });
  const response = await client.api.workspaces[':workspaceId'].orders[':orderId'][
    'return-position'
  ]['actor-bound'].$post(
    { param: { workspaceId: scope.workspaceId, orderId: scope.orderId }, json },
    { init: { signal, cache: 'no-store' } }
  );
  const rejectRetired = () => {
    if ([401, 403, 404].includes(response.status))
      throw new ApiError(response.status, 'unknown_error', 'Request failed');
    throw retire();
  };
  if (!live()) rejectRetired();
  // No raw private error payloads from this read.
  if (!response.ok)
    throw new ApiError(
      response.status,
      'unknown_error',
      'The stock record could not be confirmed.'
    );
  const cache =
    response.headers
      .get('cache-control')
      ?.toLowerCase()
      .split(',')
      .map((x) => x.trim()) ?? [];
  const mismatch = () =>
    new ApiError(502, 'response_actor_mismatch', 'Unexpected return position response.');
  if (response.status !== 200 || !cache.includes('private') || !cache.includes('no-store'))
    throw mismatch();
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    if (!live()) rejectRetired();
    throw mismatch();
  }
  if (!live()) rejectRetired();
  const result = actorBoundReturnPositionResponseSchema.safeParse(body);
  if (
    !result.success ||
    result.data.workspaceId !== scope.workspaceId ||
    result.data.memberId !== scope.memberId ||
    result.data.userId !== scope.userId ||
    result.data.position.orderId !== scope.orderId
  )
    throw mismatch();
  if (!live()) rejectRetired();
  return result.data.position;
}
