import {
  businessSettingsResponseSchema,
  updateBusinessSettingsInputSchema,
  type BusinessSettings,
  type UpdateBusinessSettingsRequest,
} from '@repo/contracts';

import { registerRequestDispatchGuard } from './authenticatedFetch';
import type { ApiClient } from './client';
import { ApiError, toApiError } from './errors';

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
  options: { signal?: AbortSignal; includeActor: true; isCurrent?: () => boolean }
): Promise<SettingsReceipt>;
export function getBusinessSettings(
  client: ApiClient,
  workspaceId: string,
  options?: { signal?: AbortSignal }
): Promise<BusinessSettings>;
export async function getBusinessSettings(
  client: ApiClient,
  workspaceId: string,
  {
    signal,
    includeActor,
    isCurrent,
  }: { signal?: AbortSignal; includeActor?: boolean; isCurrent?: () => boolean } = {}
): Promise<BusinessSettings | SettingsReceipt> {
  if (isCurrent) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    const live = () => !controller.signal.aborted && isCurrent();
    const assertCurrent = () => {
      if (!live()) throw new Error('Business settings read retired.');
    };
    const release = registerRequestDispatchGuard(controller.signal, live);
    try {
      assertCurrent();
      const response = await client.api.workspaces[':workspaceId']['business-settings'].$get(
        { param: { workspaceId } },
        { init: { signal: controller.signal, cache: 'no-store' } }
      );
      const retired = (): never => {
        if ([401, 403, 404].includes(response.status))
          throw new ApiError(response.status, 'unknown_error', 'Request failed');
        throw new Error('Business settings read retired.');
      };
      if (!live()) retired();
      if (!response.ok) {
        const error = await toApiError(response);
        if (!live()) retired();
        throw error;
      }
      let raw: unknown;
      try {
        raw = await response.json();
      } catch (error) {
        if (!live()) retired();
        throw error;
      }
      assertCurrent();
      const receipt = requireActorReceipt(parseSettingsReceipt(workspaceId, raw));
      assertCurrent();
      return receipt;
    } finally {
      release();
      signal?.removeEventListener('abort', abort);
    }
  }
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
