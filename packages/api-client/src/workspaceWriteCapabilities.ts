import {
  workspaceListItemSchema,
  workspaceWriteCapabilitiesSchema,
  type WorkspaceWriteCapabilities,
} from '@repo/contracts';

import type { ApiClient } from './client';
import { toApiError } from './errors';

/** Reads the current authenticated workspace's effective write capabilities without caching or retries. */
export async function getWorkspaceWriteCapabilities(
  client: ApiClient,
  workspaceId: string,
  { signal }: { signal?: AbortSignal } = {}
): Promise<WorkspaceWriteCapabilities> {
  const id = workspaceListItemSchema.shape.id.parse(workspaceId);
  const response = await client.api.workspaces[':workspaceId']['write-capabilities'].$get(
    { param: { workspaceId: id } },
    { init: { signal, cache: 'no-store' } }
  );
  if (response.status !== 200) throw await toApiError(response);
  const result = workspaceWriteCapabilitiesSchema.parse(await response.json());
  if (result.workspaceId.toLowerCase() !== id.toLowerCase()) {
    throw new Error('Unexpected workspace capability response.');
  }
  return result;
}
