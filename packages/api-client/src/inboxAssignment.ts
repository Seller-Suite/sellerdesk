import type { InboxAssignmentAppType } from '@repo/api';
import {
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
import { toApiError } from './errors';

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
