import {
  customerErasureImpactResponseSchema,
  type CustomerErasureImpactResponse,
} from '@repo/contracts';

import type { ApiClient } from './client';
import { toApiError } from './errors';

/** The workspace and customer whose erasure impact is read; both come from the caller's verified screen scope. */
export type CustomerPrivacyScope = { workspaceId: string; customerId: string };

/** Reads the counts-only erasure impact preview of one customer, uncached, and validates the answer strictly. */
export async function getCustomerErasureImpact(
  client: ApiClient,
  { workspaceId, customerId }: CustomerPrivacyScope,
  { signal }: { signal?: AbortSignal } = {}
): Promise<CustomerErasureImpactResponse> {
  const response = await client.api.workspaces[':workspaceId']['customer-privacy'][':customerId'][
    'erasure-impact'
  ].$get({ param: { workspaceId, customerId } }, { init: { signal, cache: 'no-store' } });
  if (!response.ok) {
    throw await toApiError(response);
  }
  return customerErasureImpactResponseSchema.parse(await response.json());
}
