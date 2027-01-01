import {
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_KEY_PATTERN,
  changeMemberRoleInputSchema,
  changeMemberRoleResponseSchema,
  memberManagementResponseSchema,
  removeMemberInputSchema,
  removeMemberResponseSchema,
  workspaceListItemSchema,
  type ChangeMemberRoleInput,
  type ChangeMemberRoleResponse,
  type MemberManagementResponse,
  type RemoveMemberInput,
  type RemoveMemberResponse,
} from '@repo/contracts';

import type { ApiClient } from './client';
import { toApiError } from './errors';

/** The workspace and member a member-administration request is scoped to; the server re-checks both. */
export type WorkspaceMemberScope = {
  workspaceId: string;
  memberId: string;
};

/** The caller keeps its key for the same intended change until the result is confirmed; retries reuse it. */
export type MemberChangeOptions = {
  idempotencyKey: string;
  signal?: AbortSignal;
  expectedMemberId?: string;
};

const EXPECTED_MEMBER_HEADER = 'X-Expected-Member-Id';

/** The optional current actor claim narrows access; it is never the server's source of authority. */
function scopeHeaders(expectedMemberId?: string): Record<string, string> {
  return expectedMemberId === undefined
    ? {}
    : { [EXPECTED_MEMBER_HEADER]: workspaceListItemSchema.shape.id.parse(expectedMemberId) };
}

/** Throws when the key could not pass the server's header check, before anything is sent. */
function assertIdempotencyKey(idempotencyKey: string): void {
  if (!IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
    throw new Error('A valid member-change idempotency key is required.');
  }
}

/** Reads the member roster with the viewer's capabilities; never cached or retried here, and an answer for another workspace is refused. */
export async function getMemberManagement(
  client: ApiClient,
  workspaceId: string,
  { signal, expectedMemberId }: { signal?: AbortSignal; expectedMemberId?: string } = {}
): Promise<MemberManagementResponse> {
  const id = workspaceListItemSchema.shape.id.parse(workspaceId);
  const response = await client.api.workspaces[':workspaceId'].members.management.$get(
    { param: { workspaceId: id } },
    { headers: scopeHeaders(expectedMemberId), init: { signal, cache: 'no-store' } }
  );
  if (response.status !== 200) {
    throw await toApiError(response);
  }
  const management = memberManagementResponseSchema.parse(await response.json());
  if (management.workspaceId !== id) {
    throw new Error('The member roster belongs to a different workspace.');
  }
  if (expectedMemberId !== undefined && management.currentMemberId !== expectedMemberId) {
    throw new Error('The member roster belongs to a different actor.');
  }
  return management;
}

/** Changes a member's role; the version is the one the roster returned, so a stale view is refused with a 409. */
export async function changeWorkspaceMemberRole(
  client: ApiClient,
  { workspaceId, memberId }: WorkspaceMemberScope,
  input: ChangeMemberRoleInput,
  { idempotencyKey, signal, expectedMemberId }: MemberChangeOptions
): Promise<ChangeMemberRoleResponse> {
  assertIdempotencyKey(idempotencyKey);
  const json = changeMemberRoleInputSchema.parse(input);
  const response = await client.api.workspaces[':workspaceId'].members[':memberId'].$patch(
    { param: { workspaceId, memberId }, json },
    {
      headers: { ...scopeHeaders(expectedMemberId), [IDEMPOTENCY_KEY_HEADER]: idempotencyKey },
      init: { signal, cache: 'no-store' },
    }
  );
  if (response.status !== 200) {
    throw await toApiError(response);
  }
  const result = changeMemberRoleResponseSchema.parse(await response.json());
  if (
    expectedMemberId !== undefined &&
    (result.member.id !== memberId || result.member.role !== json.role)
  )
    throw new Error('Unexpected member change response.');
  return result;
}

/** Removes a member, or lets the signed-in member leave when the target is themselves. */
export async function removeWorkspaceMember(
  client: ApiClient,
  { workspaceId, memberId }: WorkspaceMemberScope,
  input: RemoveMemberInput,
  { idempotencyKey, signal, expectedMemberId }: MemberChangeOptions
): Promise<RemoveMemberResponse> {
  assertIdempotencyKey(idempotencyKey);
  const json = removeMemberInputSchema.parse(input);
  const response = await client.api.workspaces[':workspaceId'].members[':memberId'].remove.$post(
    { param: { workspaceId, memberId }, json },
    {
      headers: { ...scopeHeaders(expectedMemberId), [IDEMPOTENCY_KEY_HEADER]: idempotencyKey },
      init: { signal, cache: 'no-store' },
    }
  );
  if (response.status !== 200) {
    throw await toApiError(response);
  }
  const result = removeMemberResponseSchema.parse(await response.json());
  if (
    expectedMemberId !== undefined &&
    (result.memberId !== memberId ||
      result.outcome !== (memberId === expectedMemberId ? 'left' : 'removed'))
  )
    throw new Error('Unexpected member removal response.');
  return result;
}
