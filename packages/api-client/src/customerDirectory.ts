import {
  customerDirectoryDetailSchema,
  customerDirectoryItemSchema,
  customerDirectoryListBodySchema,
  customerDirectoryListResponseSchema,
  type CustomerDirectoryDetail,
  type CustomerDirectoryListBody,
  type CustomerDirectoryListResponse,
} from '@repo/contracts';
import type { ApiClient } from './client';
import { toApiError } from './errors';

/** Lists or explicitly searches one page of customers; text and cursors travel in the body, never the URL, and are not cached. */
export async function listCustomerDirectory(
  client: ApiClient,
  workspaceId: string,
  input: CustomerDirectoryListBody,
  { signal }: { signal?: AbortSignal } = {}
): Promise<CustomerDirectoryListResponse> {
  const response = await client.api.workspaces[':workspaceId'].customers.search.$post(
    { param: { workspaceId }, json: customerDirectoryListBodySchema.parse(input) },
    { init: { signal, cache: 'no-store' } }
  );
  if (!response.ok) throw await toApiError(response);
  return customerDirectoryListResponseSchema.parse(await response.json());
}

/** Reads one customer's masked profile by opaque id; the id is validated before any request is made. */
export async function getCustomerDirectoryDetail(
  client: ApiClient,
  workspaceId: string,
  customerId: string,
  { signal }: { signal?: AbortSignal } = {}
): Promise<CustomerDirectoryDetail> {
  const response = await client.api.workspaces[':workspaceId'].customers[':customerId'].$get(
    {
      param: {
        workspaceId,
        customerId: customerDirectoryItemSchema.shape.customerId.parse(customerId),
      },
    },
    { init: { signal, cache: 'no-store' } }
  );
  if (!response.ok) throw await toApiError(response);
  return customerDirectoryDetailSchema.parse(await response.json());
}
