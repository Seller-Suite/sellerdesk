import {
  listOrdersResponseSchema,
  compatibleOrderDetailResponseSchema,
  type ListOrdersQuery,
  type SearchOrdersBody,
  type ListOrdersResponse,
  type OrderDetail,
} from '@repo/contracts';

import type { ApiClient } from './client';
import { toApiError } from './errors';

/** Lists a workspace's orders using the server's exact filters and opaque cursor. */
export async function listOrders(
  client: ApiClient,
  workspaceId: string,
  query: ListOrdersQuery,
  { signal }: { signal?: AbortSignal } = {}
): Promise<ListOrdersResponse> {
  const response = await client.api.workspaces[':workspaceId'].orders.$get(
    { param: { workspaceId }, query: { ...query, limit: String(query.limit) } },
    { init: { signal } }
  );
  if (!response.ok) throw await toApiError(response);
  return listOrdersResponseSchema.parse(await response.json());
}

/** Reads a single order snapshot; errors preserve the API status and no data is inferred locally. */
export async function getOrder(
  client: ApiClient,
  workspaceId: string,
  orderId: string,
  { signal }: { signal?: AbortSignal } = {}
): Promise<OrderDetail> {
  const response = await client.api.workspaces[':workspaceId'].orders[':orderId'].$get(
    { param: { workspaceId, orderId } },
    { init: { signal } }
  );
  if (!response.ok) throw await toApiError(response);
  const body: unknown = await response.json();
  const order = body && typeof body === 'object' && 'order' in body ? body.order : undefined;
  return compatibleOrderDetailResponseSchema.parse({ order }).order;
}

/** Searches via a non-caching JSON body: customer names and phone fragments never enter a URL. */
export async function searchOrders(
  client: ApiClient,
  workspaceId: string,
  body: SearchOrdersBody,
  { signal }: { signal?: AbortSignal } = {}
): Promise<ListOrdersResponse> {
  const response = await client.api.workspaces[':workspaceId'].orders.search.$post(
    { param: { workspaceId }, json: body },
    { init: { signal, cache: 'no-store' } }
  );
  if (!response.ok) throw await toApiError(response);
  return listOrdersResponseSchema.parse(await response.json());
}
