import {
  businessSettingsResponseSchema,
  updateBusinessSettingsInputSchema,
  type BusinessSettings,
  type UpdateBusinessSettingsRequest,
} from '@repo/contracts';

import type { ApiClient } from './client';
import { toApiError } from './errors';

/** Parses a settings response and refuses one that belongs to another workspace, so private data can never be cached under the wrong scope. */
function parseSettingsReceipt(workspaceId: string, body: unknown) {
  const receipt = businessSettingsResponseSchema.parse(body);
  const { settings } = receipt;
  if (settings.workspaceId.toLowerCase() !== workspaceId.toLowerCase()) {
    throw new Error('The business settings response is for a different workspace.');
  }
  return receipt;
}

type SettingsReceipt = { settings: BusinessSettings; actorMemberId: string };
function requireActorReceipt(
  receipt: ReturnType<typeof parseSettingsReceipt>,
  expectedMemberId?: string
): SettingsReceipt {
  if (
    !receipt.actorMemberId ||
    (expectedMemberId && receipt.actorMemberId.toLowerCase() !== expectedMemberId.toLowerCase())
  ) {
    throw new Error('Business settings actor receipt is missing or does not match.');
  }
  return { settings: receipt.settings, actorMemberId: receipt.actorMemberId };
}

/** Legacy reads return settings; strict reads also require the server-attested actor. Both are no-store. */
export function getBusinessSettings(
  client: ApiClient,
  workspaceId: string,
  options: { signal?: AbortSignal; includeActor: true }
): Promise<SettingsReceipt>;
export function getBusinessSettings(
  client: ApiClient,
  workspaceId: string,
  options?: { signal?: AbortSignal }
): Promise<BusinessSettings>;
export async function getBusinessSettings(
  client: ApiClient,
  workspaceId: string,
  { signal, includeActor }: { signal?: AbortSignal; includeActor?: boolean } = {}
): Promise<BusinessSettings | SettingsReceipt> {
  const response = await client.api.workspaces[':workspaceId']['business-settings'].$get(
    { param: { workspaceId } },
    { init: { signal, cache: 'no-store' } }
  );
  if (!response.ok) throw await toApiError(response);
  const receipt = parseSettingsReceipt(workspaceId, await response.json());
  return includeActor ? requireActorReceipt(receipt) : receipt.settings;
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
  const parsed = updateBusinessSettingsInputSchema.parse(input);
  const response = await client.api.workspaces[':workspaceId']['business-settings'].$patch(
    { param: { workspaceId }, json: parsed },
    { init: { signal, cache: 'no-store' } }
  );
  if (!response.ok) throw await toApiError(response);
  const receipt = parseSettingsReceipt(workspaceId, await response.json());
  return parsed.expectedMemberId
    ? requireActorReceipt(receipt, parsed.expectedMemberId).settings
    : receipt.settings;
}
