import {
  customerPickerBodySchema,
  customerPickerResponseSchema,
  type CustomerPickerBody,
  type CustomerPickerResponse,
} from '@repo/contracts';

import type { ApiClient } from './client';
import { toApiError } from './errors';

/** Explicit, scoped customer lookup; names or phone fragments never enter URLs, and results cannot be cached. */
export async function searchOrderCustomers(
  client: ApiClient,
  workspaceId: string,
  input: CustomerPickerBody,
  { signal }: { signal?: AbortSignal } = {}
): Promise<CustomerPickerResponse> {
  const response = await client.api.workspaces[':workspaceId']['order-customers'].search.$post(
    { param: { workspaceId }, json: customerPickerBodySchema.parse(input) },
    { init: { signal, cache: 'no-store' } }
  );
  if (!response.ok) throw await toApiError(response);
  return customerPickerResponseSchema.parse(await response.json());
}
