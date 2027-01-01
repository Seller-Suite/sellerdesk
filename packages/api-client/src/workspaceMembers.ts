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

import { registerRequestDispatchGuard } from './authenticatedFetch';
import type { ApiClient } from './client';
import { ApiError, toApiError } from './errors';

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

/** A strict read is tied to the actual mounted actor opening. No default client or legacy fallback. */
export type MemberManagementReadAttempt = Readonly<{
  client: ApiClient;
  workspaceId: string;
  expectedMemberId: string;
  isCurrent: () => boolean;
}>;
export class MemberManagementReadRetired extends Error {
  constructor() {
    super('The team roster opening is no longer current.');
    this.name = 'MemberManagementReadRetired';
  }
}
export class MemberManagementScopeMismatch extends Error {
  constructor() {
    super('The member roster belongs to a different actor.');
    this.name = 'MemberManagementScopeMismatch';
  }
}

/** Uses the existing current member-bound GET; guard before native credentials, actual dispatch,
 * HTTP/error decoding and schema projection. A retired genuine refusal exposes status only. */
export async function getActorBoundMemberManagement(
  attempt: MemberManagementReadAttempt,
  signal?: AbortSignal
): Promise<MemberManagementResponse> {
  const { client, workspaceId, expectedMemberId, isCurrent } = attempt;
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  const live = () =>
    !controller.signal.aborted &&
    attempt.client === client &&
    attempt.workspaceId === workspaceId &&
    attempt.expectedMemberId === expectedMemberId &&
    attempt.isCurrent === isCurrent &&
    isCurrent();
  const assertCurrent = () => {
    if (!live()) throw new MemberManagementReadRetired();
  };
  const release = registerRequestDispatchGuard(controller.signal, live);
  try {
    assertCurrent();
    // The deployed expected-member middleware compares its canonical UUID
    // spelling. Normalize only validated UUIDs; opaque opening remains exact.
    const id = workspaceListItemSchema.shape.id.parse(workspaceId).toLowerCase();
    const memberId = workspaceListItemSchema.shape.id.parse(expectedMemberId).toLowerCase();
    const response = await client.api.workspaces[':workspaceId'].members.management.$get(
      { param: { workspaceId: id } },
      { headers: scopeHeaders(memberId), init: { signal: controller.signal, cache: 'no-store' } }
    );
    function retired(): never {
      if ([401, 403, 404].includes(response.status))
        throw new ApiError(response.status, 'unknown_error', 'Request failed');
      throw new MemberManagementReadRetired();
    }
    if (!live()) retired();
    if (response.status !== 200) {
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
    const management = memberManagementResponseSchema.parse(raw);
    assertCurrent();
    if (
      management.workspaceId.toLowerCase() !== id ||
      management.currentMemberId.toLowerCase() !== memberId ||
      new Set(management.members.map(({ id }) => id.toLowerCase())).size !==
        management.members.length ||
      management.members.filter((member) => member.isCurrent).length !== 1 ||
      !management.members.some((member) => member.id.toLowerCase() === memberId && member.isCurrent)
    )
      throw new MemberManagementScopeMismatch();
    return management;
  } finally {
    release();
    signal?.removeEventListener('abort', abort);
  }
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
