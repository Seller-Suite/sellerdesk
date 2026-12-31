import {
  businessSettingsResponseSchema,
  updateBusinessSettingsInputSchema,
  type BusinessSettings,
  type UpdateBusinessSettingsRequest,
} from '@repo/contracts';

import type { ApiClient } from './client';
import { toApiError } from './errors';

/** Parses a settings response and refuses one that belongs to another workspace, so private data can never be cached under the wrong scope. */
function parseSettingsFor(workspaceId: string, body: unknown): BusinessSettings {
  const { settings } = businessSettingsResponseSchema.parse(body);
  if (settings.workspaceId.toLowerCase() !== workspaceId.toLowerCase()) {
    throw new Error('The business settings response is for a different workspace.');
  }
  return settings;
}

/** Reads the workspace's business settings; the response is never cached and failures throw an ApiError. */
export async function getBusinessSettings(
  client: ApiClient,
  workspaceId: string,
  { signal }: { signal?: AbortSignal } = {}
): Promise<BusinessSettings> {
  const response = await client.api.workspaces[':workspaceId']['business-settings'].$get(
    { param: { workspaceId } },
    { init: { signal, cache: 'no-store' } }
  );
  if (!response.ok) throw await toApiError(response);
  return parseSettingsFor(workspaceId, await response.json());
}

/**
 * Saves a change against the version the seller last saw; a stale version throws an ApiError with
 * code settings_version_conflict. The body is validated before it leaves the client.
 */
export async function updateBusinessSettings(
  client: ApiClient,
  workspaceId: string,
  input: UpdateBusinessSettingsRequest,
  { signal }: { signal?: AbortSignal } = {}
): Promise<BusinessSettings> {
  const response = await client.api.workspaces[':workspaceId']['business-settings'].$patch(
    { param: { workspaceId }, json: updateBusinessSettingsInputSchema.parse(input) },
    { init: { signal, cache: 'no-store' } }
  );
  if (!response.ok) throw await toApiError(response);
  return parseSettingsFor(workspaceId, await response.json());
}
