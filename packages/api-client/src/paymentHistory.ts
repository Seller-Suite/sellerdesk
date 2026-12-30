import {
  paymentHistoryResponseSchema,
  type PaymentHistoryQuery,
  type PaymentHistoryResponse,
} from '@repo/contracts';

import type { ApiClient } from './client';
import { toApiError } from './errors';
import type { OrderRequestOptions, OrderScope } from './orderDetail';

/** Reads a bounded private monetary history page from the authorized order's endpoint. */
export async function getPaymentHistory(
  client: ApiClient,
  scope: OrderScope,
  { limit, cursor }: PaymentHistoryQuery,
  { signal }: OrderRequestOptions = {}
): Promise<PaymentHistoryResponse> {
  const response = await client.api.workspaces[':workspaceId'].orders[':orderId'][
    'payment-history'
  ].$get(
    { param: scope, query: { limit: String(limit), ...(cursor ? { cursor } : {}) } },
    { init: { signal, cache: 'no-store' } }
  );
  if (!response.ok) {
    throw await toApiError(response);
  }
  return paymentHistoryResponseSchema.parse(await response.json());
}
