import { receiptHealthSchema, type ReceiptHealth } from '@repo/contracts';

import type { ApiClient } from './client';
import { ApiError, toApiError } from './errors';

/** The code of the rejection raised when a snapshot names a different workspace than the one requested. */
export const RECEIPT_HEALTH_WORKSPACE_MISMATCH = 'response_workspace_mismatch';

/**
 * Reads the workspace's setup readiness snapshot. The body is parsed through the strict contract and
 * must name exactly the workspace that was asked for; a body for any other workspace is rejected
 * and never returned.
 */
export async function getReceiptHealth(
  client: ApiClient,
  { workspaceId }: { workspaceId: string },
  { signal }: { signal?: AbortSignal } = {}
): Promise<ReceiptHealth> {
  const response = await client.api.workspaces[':workspaceId'].inbox.setup.$get(
    { param: { workspaceId } },
    { init: { signal, cache: 'no-store' } }
  );
  if (!response.ok) {
    throw await toApiError(response);
  }
  const health = receiptHealthSchema.parse(await response.json());
  if (health.workspaceId !== workspaceId) {
    throw new ApiError(
      502,
      RECEIPT_HEALTH_WORKSPACE_MISMATCH,
      'The response belongs to a different workspace.'
    );
  }
  return health;
}
