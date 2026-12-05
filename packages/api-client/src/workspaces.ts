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

/** Lists the workspaces the signed-in user belongs to; failures throw an ApiError. */
export async function listWorkspaces(
  client: ApiClient,
  { signal }: { signal?: AbortSignal } = {}
): Promise<WorkspaceListItem[]> {
  const response = await client.api.workspaces.$get({}, { init: { signal } });
  if (!response.ok) {
    throw await toApiError(response);
  }
  const { workspaces } = listWorkspacesResponseSchema.parse(await response.json());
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
