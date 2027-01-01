import type { InboxAssignmentAppType } from '@repo/api';
import {
  actorBoundAssignmentChangeRequestSchema,
  actorBoundAssignmentChangeResponseSchema,
  actorBoundAssignmentRequestSchema,
  actorBoundAssignmentResponseSchema,
  actorBoundAssignmentRosterResponseSchema,
  assignConversationResultSchema,
  conversationAssignmentSchema,
  isAssignableMemberRole,
  isAssignmentResultForRequest,
  workspaceMembersResponseSchema,
  type AssignConversationInput,
  type AssignConversationResult,
  type ConversationAssignment,
  type WorkspaceMember,
} from '@repo/contracts';
import { hc } from 'hono/client';

import { createAuthenticatedFetch } from './authenticatedFetch';
import type { ApiClient, ApiClientOptions } from './client';
import { ApiError, toApiError } from './errors';

/** The typed Hono client for the conversation assignment routes. */
export type InboxAssignmentClient = ReturnType<typeof hc<InboxAssignmentAppType>>;

/** The workspace and conversation a request is scoped to; the server re-checks both. */
export type ConversationScope = {
  workspaceId: string;
  conversationId: string;
};

/** Optional cancellation signal for a request that may be abandoned. */
export type AssignmentRequestOptions = {
  signal?: AbortSignal;
};

/** The message of the error thrown when a success body does not answer the request that was sent. */
export const ASSIGNMENT_RESPONSE_MISMATCH_MESSAGE =
  'The assignment response did not match the request.';

/** Thrown when a success body is about another conversation, or is not the answer to the change that was sent. */
export class AssignmentResponseMismatchError extends Error {
  constructor() {
    super(ASSIGNMENT_RESPONSE_MISMATCH_MESSAGE);
    this.name = 'AssignmentResponseMismatchError';
  }
}

// Refuses an assignment body that names another conversation than the one asked for, so a misrouted answer is never cached or shown.
function assertSameConversation<T extends { conversationId: string }>(
  body: T,
  requestedConversationId: string
): T {
  if (body.conversationId.toLowerCase() !== requestedConversationId.toLowerCase()) {
    throw new AssignmentResponseMismatchError();
  }
  return body;
}

// Builds the typed assignment client with the same session transport as the main API client.
export function createInboxAssignmentClient(
  baseUrl: string,
  options: ApiClientOptions = {}
): InboxAssignmentClient {
  const fetchImplementation = options.auth
    ? createAuthenticatedFetch(options.auth, options.fetch)
    : options.fetch;
  return hc<InboxAssignmentAppType>(baseUrl, { fetch: fetchImplementation });
}

// Reads who currently handles a conversation and the assignment revision; a non-success response throws an ApiError, and an
// answer about another conversation or with extra fields throws instead of being returned.
export async function getConversationAssignment(
  client: InboxAssignmentClient,
  scope: ConversationScope,
  { signal }: AssignmentRequestOptions = {}
): Promise<ConversationAssignment> {
  const response = await client.api.workspaces[':workspaceId'].inbox.conversations[
    ':conversationId'
  ].assignment.$get({ param: scope }, { init: { signal, cache: 'no-store' } });
  if (!response.ok) {
    throw await toApiError(response);
  }
  return assertSameConversation(
    conversationAssignmentSchema.parse(await response.json()),
    scope.conversationId
  );
}

// Assigns or unassigns a conversation, naming the assignment revision the caller saw so the server can refuse a stale view.
export async function changeConversationAssignment(
  client: InboxAssignmentClient,
  scope: ConversationScope,
  input: AssignConversationInput,
  { signal }: AssignmentRequestOptions = {}
): Promise<AssignConversationResult> {
  const response = await client.api.workspaces[':workspaceId'].inbox.conversations[
    ':conversationId'
  ].assignee.$put({ param: scope, json: input }, { init: { signal } });
  if (!response.ok) {
    throw await toApiError(response);
  }
  const result = assertSameConversation(
    assignConversationResultSchema.parse(await response.json()),
    scope.conversationId
  );
  // The answer must be about this very request: the asked-for handler and a revision that fits the outcome.
  if (!isAssignmentResultForRequest({ conversationId: scope.conversationId, ...input }, result)) {
    throw new AssignmentResponseMismatchError();
  }
  return result;
}

// Lists the active members who may receive conversations, from the existing authorized member list; no email or user id is exposed.
export async function listAssignableMembers(
  client: ApiClient,
  workspaceId: string,
  { signal }: AssignmentRequestOptions = {}
): Promise<WorkspaceMember[]> {
  const response = await client.api.workspaces[':workspaceId'].members.$get(
    { param: { workspaceId } },
    { init: { signal, cache: 'no-store' } }
  );
  if (!response.ok) {
    throw await toApiError(response);
  }
  const { members } = workspaceMembersResponseSchema.parse(await response.json());
  return members.filter((member) => isAssignableMemberRole(member.role));
}

/** A staged assignment request is owned by exactly one canonical host opening. */
export type ActorBoundAssignmentAttempt = Readonly<{
  client: InboxAssignmentClient;
  workspaceId: string;
  conversationId: string;
  memberId: string;
  /** A synchronous live root, selection, conversation and capability/connection check. */
  isCurrent: () => boolean;
}>;

export class AssignmentAttemptRetiredError extends Error {
  constructor() {
    super('Assignment opening retired.');
    this.name = 'AssignmentAttemptRetiredError';
  }
}

function createBoundGuard(
  client: InboxAssignmentClient,
  attempt: ActorBoundAssignmentAttempt,
  signal?: AbortSignal
) {
  const expected = { ...attempt };
  const live = () =>
    client === expected.client &&
    attempt.client === expected.client &&
    attempt.workspaceId === expected.workspaceId &&
    attempt.memberId === expected.memberId &&
    attempt.conversationId === expected.conversationId &&
    attempt.isCurrent === expected.isCurrent &&
    !signal?.aborted &&
    expected.isCurrent();
  return { expected, live };
}

/** Never decode a retired body. A concrete late authorization refusal can still retire
 * the original host's same-auth latch, without exposing its private body. */
function retiredResponse(response: { status: number }): never {
  if ([401, 403, 404].includes(response.status))
    throw new ApiError(response.status, 'unknown_error', 'Request failed');
  throw new AssignmentAttemptRetiredError();
}

async function guardedBoundResponse<T>(
  response: { status: number; ok: boolean; json(): Promise<unknown> },
  live: () => boolean,
  schema: { parse(value: unknown): T }
): Promise<T> {
  if (!live()) retiredResponse(response);
  if (!response.ok) {
    let error: unknown;
    try {
      error = await toApiError(response);
    } catch (thrown) {
      error = thrown;
    }
    if (!live()) retiredResponse(response);
    throw error;
  }
  if (response.status !== 200) throw new AssignmentResponseMismatchError();
  let raw: unknown;
  try {
    raw = await response.json();
  } catch (error) {
    if (!live()) retiredResponse(response);
    throw error;
  }
  if (!live()) retiredResponse(response);
  const parsed = schema.parse(raw);
  if (!live()) retiredResponse(response);
  return parsed;
}

function assertAttestation(
  attempt: ActorBoundAssignmentAttempt,
  result: { workspaceId: string; memberId: string },
  conversationId: string
) {
  if (
    result.workspaceId.toLowerCase() !== attempt.workspaceId.toLowerCase() ||
    result.memberId.toLowerCase() !== attempt.memberId.toLowerCase() ||
    conversationId.toLowerCase() !== attempt.conversationId.toLowerCase()
  )
    throw new AssignmentResponseMismatchError();
}

export async function getActorBoundAssignment(
  client: InboxAssignmentClient,
  attempt: ActorBoundAssignmentAttempt,
  { signal }: AssignmentRequestOptions = {}
): Promise<ConversationAssignment> {
  const { expected, live } = createBoundGuard(client, attempt, signal);
  if (!live()) throw new AssignmentAttemptRetiredError();
  const param = { workspaceId: expected.workspaceId, conversationId: expected.conversationId };
  const json = actorBoundAssignmentRequestSchema.parse({ expectedMemberId: expected.memberId });
  const response = await client.api.workspaces[':workspaceId'].inbox.conversations[
    ':conversationId'
  ].assignment['actor-bound'].$post({ param, json }, { init: { signal, cache: 'no-store' } });
  const result = await guardedBoundResponse(response, live, actorBoundAssignmentResponseSchema);
  if (!live()) retiredResponse(response);
  assertAttestation(expected, result, result.assignment.conversationId);
  return result.assignment;
}

export async function listActorBoundAssignmentMembers(
  client: InboxAssignmentClient,
  attempt: ActorBoundAssignmentAttempt,
  { signal }: AssignmentRequestOptions = {}
): Promise<WorkspaceMember[]> {
  const { expected, live } = createBoundGuard(client, attempt, signal);
  if (!live()) throw new AssignmentAttemptRetiredError();
  const param = { workspaceId: expected.workspaceId, conversationId: expected.conversationId };
  const json = actorBoundAssignmentRequestSchema.parse({ expectedMemberId: expected.memberId });
  const response = await client.api.workspaces[':workspaceId'].inbox.conversations[
    ':conversationId'
  ].assignment['actor-bound-members'].$post(
    { param, json },
    { init: { signal, cache: 'no-store' } }
  );
  const result = await guardedBoundResponse(
    response,
    live,
    actorBoundAssignmentRosterResponseSchema
  );
  if (!live()) retiredResponse(response);
  assertAttestation(expected, result, result.conversationId);
  if (!result.members.some((member) => member.id === expected.memberId))
    throw new AssignmentResponseMismatchError();
  return result.members.filter((member) => isAssignableMemberRole(member.role));
}

export async function changeActorBoundAssignment(
  client: InboxAssignmentClient,
  attempt: ActorBoundAssignmentAttempt,
  input: AssignConversationInput,
  { signal }: AssignmentRequestOptions = {}
): Promise<AssignConversationResult> {
  const { expected, live } = createBoundGuard(client, attempt, signal);
  if (!live()) throw new AssignmentAttemptRetiredError();
  const param = { workspaceId: expected.workspaceId, conversationId: expected.conversationId };
  const json = actorBoundAssignmentChangeRequestSchema.parse({
    ...input,
    expectedMemberId: expected.memberId,
  });
  const response = await client.api.workspaces[':workspaceId'].inbox.conversations[
    ':conversationId'
  ].assignee['actor-bound'].$put({ param, json }, { init: { signal, cache: 'no-store' } });
  const result = await guardedBoundResponse(
    response,
    live,
    actorBoundAssignmentChangeResponseSchema
  );
  if (!live()) retiredResponse(response);
  assertAttestation(expected, result, result.result.conversationId);
  if (
    !isAssignmentResultForRequest(
      {
        conversationId: expected.conversationId,
        assigneeMemberId: json.assigneeMemberId,
        expectedAssignmentRevision: json.expectedAssignmentRevision,
      },
      result.result
    )
  )
    throw new AssignmentResponseMismatchError();
  return result.result;
}
