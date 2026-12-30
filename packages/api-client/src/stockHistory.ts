import {
  stockHistoryQuerySchema,
  stockHistoryResponseSchema,
  type StockHistoryQuery,
  type StockHistoryResponse,
} from '@repo/contracts';

import type { ApiClient } from './client';
import { toApiError } from './errors';

/** Filters and paging a caller may choose; the workspace comes from the path and the cursor is server-issued. */
export type StockHistoryFilters = Partial<StockHistoryQuery>;

/** Reads one private, bounded page of a workspace's stock movements; a non-success response throws an ApiError. */
export async function getStockHistory(
  client: ApiClient,
  workspaceId: string,
  filters: StockHistoryFilters = {},
  { signal }: { signal?: AbortSignal } = {}
): Promise<StockHistoryResponse> {
  const { limit, cursor, productId, variantId, from, to } = stockHistoryQuerySchema.parse(filters);
  const response = await client.api.workspaces[':workspaceId'].inventory['stock-movements'].$get(
    {
      param: { workspaceId },
      query: {
        limit: String(limit),
        ...(cursor ? { cursor } : {}),
        ...(productId ? { productId } : {}),
        ...(variantId ? { variantId } : {}),
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
      },
    },
    { init: { signal, cache: 'no-store' } }
  );
  if (!response.ok) {
    throw await toApiError(response);
  }
  return stockHistoryResponseSchema.parse(await response.json());
}
