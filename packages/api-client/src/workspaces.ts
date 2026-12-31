import {
  createWorkspaceResponseSchema,
  IDEMPOTENCY_KEY_HEADER,
  listWorkspacesResponseSchema,
  type CreateWorkspaceRequest,
  type WorkspaceListItem,
} from '@repo/contracts';

import type { ApiClient } from './client';
import { toApiError } from './errors';

export type CreateWorkspaceOptions = {
  idempotencyKey: string;
  signal?: AbortSignal;
};

export type CreateWorkspaceOutcome = {
  workspace: WorkspaceListItem;
  /** True when the server recognised the key and returned the workspace from the first attempt. */
  replayed: boolean;
};

/**
 * Lists the workspaces the signed-in user belongs to; failures throw an ApiError. Only a 200 with a body that matches the
 * contract and names each workspace once is accepted, and a read whose signal was aborted while the body was arriving throws
 * instead of returning, so a retired read can never hand its list to a newer owner.
 */
export async function listWorkspaces(
  client: ApiClient,
  { signal }: { signal?: AbortSignal } = {}
): Promise<WorkspaceListItem[]> {
  const response = await client.api.workspaces.$get({}, { init: { signal } });
  if (!response.ok) {
    throw await toApiError(response);
  }
  if (response.status !== 200) {
    throw new Error('Unexpected workspace list response.');
  }
  const { workspaces } = listWorkspacesResponseSchema.parse(await response.json());
  // Some native AbortSignal implementations lack throwIfAborted, so the check is spelled out.
  if (signal?.aborted) {
    throw Object.assign(new Error('The workspace list read was aborted.'), { name: 'AbortError' });
  }
  if (new Set(workspaces.map(({ id }) => id)).size !== workspaces.length) {
    throw new Error('Unexpected workspace list response.');
  }
  return workspaces;
}

/** Creates a workspace, sending the idempotency key so a retry cannot create a second one; failures throw an ApiError. */
export async function createWorkspace(
  client: ApiClient,
  input: CreateWorkspaceRequest,
  { idempotencyKey, signal }: CreateWorkspaceOptions
): Promise<CreateWorkspaceOutcome> {
  const response = await client.api.workspaces.$post(
    { json: input },
    { headers: { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey }, init: { signal } }
  );
  if (response.status !== 200 && response.status !== 201) {
    throw await toApiError(response);
  }
  const { workspace } = createWorkspaceResponseSchema.parse(await response.json());
  return { workspace, replayed: response.status === 200 };
}
