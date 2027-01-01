import {
  actorBoundInboxSendPathSchema,
  actorBoundInboxRetryPathSchema,
  actorBoundInboxSendRequestSchema,
  actorBoundInboxSendResponseSchema,
  actorBoundInboxRetryRequestSchema,
  actorBoundInboxRetryResponseSchema,
  type RetryMessageInput,
  type SendMessageInput,
} from '@repo/contracts';

import { createApiClient, type ApiClient, type ApiClientOptions } from './client';
import { ApiError, toApiError } from './errors';

export type ActorBoundInboxOutboundClient = Readonly<{
  rootClient: ApiClient;
  request: (isCurrent: () => boolean) => ApiClient;
}>;

/** Staged only. Requires the actual authenticated transport; no raw, unguarded client fallback.
 * One request captures the current parent auth registration, and checks the opening before and after native credentials. */
export function createActorBoundInboxOutboundClient(
  rootClient: ApiClient,
  baseUrl: string,
  options: ApiClientOptions & { auth: NonNullable<ApiClientOptions['auth']> }
): ActorBoundInboxOutboundClient {
  const auth = { ...options.auth };
  if (!options.auth) throw new Error('Authenticated outbound transport required.');
  return Object.freeze({
    rootClient,
    request(isCurrent: () => boolean) {
      return createApiClient(baseUrl, {
        fetch: options.fetch,
        auth: {
          ...auth,
          captureRequestCurrent: () => {
            const rootCurrent = auth.captureRequestCurrent?.();
            return () => isCurrent() && (!auth.captureRequestCurrent || rootCurrent?.() === true);
          },
        },
      });
    },
  });
}

/** Platform host owns the immutable attempt and must bind isCurrent to actual root session,
 * selection, member, conversation, focus and connectivity receipts. The exact session id stays local. */
export type ActorBoundInboxOutboundAttempt = Readonly<{
  client: ActorBoundInboxOutboundClient;
  rootClient: ApiClient;
  workspaceId: string;
  conversationId: string;
  userId: string;
  sessionId: string;
  memberId: string;
}>;

export class InboxOutboundAttemptRetiredError extends Error {
  constructor() {
    super('Outbound opening retired.');
    this.name = 'InboxOutboundAttemptRetiredError';
  }
}

function mismatch(): never {
  throw new ApiError(
    502,
    'response_actor_mismatch',
    'The message response did not match the request.'
  );
}

function bound(
  client: ActorBoundInboxOutboundClient,
  attempt: ActorBoundInboxOutboundAttempt,
  isCurrent: (attempt: ActorBoundInboxOutboundAttempt) => boolean,
  signal?: AbortSignal
) {
  const expected = { ...attempt };
  const live = () =>
    !signal?.aborted &&
    attempt.client === client &&
    expected.client === client &&
    expected.rootClient === client.rootClient &&
    attempt.rootClient === expected.rootClient &&
    Boolean(expected.sessionId) &&
    attempt.sessionId === expected.sessionId &&
    attempt.userId === expected.userId &&
    attempt.memberId === expected.memberId &&
    attempt.workspaceId === expected.workspaceId &&
    attempt.conversationId === expected.conversationId &&
    isCurrent(attempt);
  const assert = () => {
    if (!live()) throw new InboxOutboundAttemptRetiredError();
  };
  assert();
  return { expected, live, assert };
}

function retired(status: number): never {
  // A late concrete refusal belongs only to the captured host's original registry.
  if ([401, 403, 404].includes(status))
    throw new ApiError(status, 'unknown_error', 'Request failed');
  throw new InboxOutboundAttemptRetiredError();
}

async function responseBody<T>(
  response: { ok: boolean; status: number; json(): Promise<unknown> },
  live: () => boolean,
  schema: { parse(value: unknown): T }
): Promise<T> {
  if (!live()) retired(response.status);
  if (!response.ok) {
    let error: unknown;
    try {
      error = await toApiError(response);
    } catch (thrown) {
      error = thrown;
    }
    if (!live()) retired(response.status);
    throw error;
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    if (!live()) retired(response.status);
    throw error;
  }
  if (!live()) retired(response.status);
  const parsed = schema.parse(body);
  if (!live()) retired(response.status);
  return parsed;
}

/** These values have been validated by the request/path and response UUID schemas.
 * Only hexadecimal spelling is normalized; the live opening's opaque identity stays exact. */
function sameUuid(left: string, right: string) {
  return left.toLowerCase() === right.toLowerCase();
}

function attest(
  expected: ActorBoundInboxOutboundAttempt,
  response: {
    workspaceId: string;
    userId: string;
    memberId: string;
    result: { conversationId: string };
  }
) {
  if (
    !sameUuid(response.workspaceId, expected.workspaceId) ||
    !sameUuid(response.userId, expected.userId) ||
    !sameUuid(response.memberId, expected.memberId) ||
    !sameUuid(response.result.conversationId, expected.conversationId)
  )
    mismatch();
}

function throwTransport(error: unknown, live: () => boolean): never {
  if (!live()) throw new InboxOutboundAttemptRetiredError();
  throw error;
}

/** Never replay, enqueue a second call, or interpret a 202 as delivered. The caller owns
 * explicit recovery with the original clientMessageId and canonical content. */
export async function sendActorBoundInboxMessage(
  client: ActorBoundInboxOutboundClient,
  attempt: ActorBoundInboxOutboundAttempt,
  isCurrent: (attempt: ActorBoundInboxOutboundAttempt) => boolean,
  input: SendMessageInput,
  { signal }: { signal?: AbortSignal } = {}
) {
  const { expected, live, assert } = bound(client, attempt, isCurrent, signal);
  const json = actorBoundInboxSendRequestSchema.parse({
    expectedUserId: expected.userId,
    expectedMemberId: expected.memberId,
    input,
  });
  assert();
  const route =
    client.request(live).api.workspaces[':workspaceId'].inbox.conversations[':conversationId'];
  const response = await route.messages['actor-bound']
    .$post(
      {
        param: actorBoundInboxSendPathSchema.parse({
          workspaceId: expected.workspaceId,
          conversationId: expected.conversationId,
        }),
        json,
      },
      { init: { signal, cache: 'no-store' } }
    )
    .catch((error: unknown) => throwTransport(error, live));
  const answer = await responseBody(response, live, actorBoundInboxSendResponseSchema);
  assert();
  attest(expected, answer);
  const status = Number(response.status);
  if (
    !sameUuid(answer.clientMessageId, json.input.clientMessageId) ||
    answer.result.isPrivate !== json.input.isPrivate ||
    (status !== 200 && status !== (answer.result.isPrivate ? 201 : 202)) ||
    (status === 202 &&
      (answer.result.deliveryStatus !== 'pending' ||
        answer.result.retryEligible ||
        answer.result.partialDelivery ||
        answer.result.sendAbandoned))
  )
    mismatch();
  return { status: status as 200 | 201 | 202, ...answer };
}

/** Exactly one explicit retry request against an already-known message; the server still
 * re-evaluates all eligibility, duplicate acknowledgement and canonical payload constraints. */
export async function retryActorBoundInboxMessage(
  client: ActorBoundInboxOutboundClient,
  attempt: ActorBoundInboxOutboundAttempt,
  isCurrent: (attempt: ActorBoundInboxOutboundAttempt) => boolean,
  messageId: string,
  input: RetryMessageInput,
  { signal }: { signal?: AbortSignal } = {}
) {
  const { expected, live, assert } = bound(client, attempt, isCurrent, signal);
  const json = actorBoundInboxRetryRequestSchema.parse({
    expectedUserId: expected.userId,
    expectedMemberId: expected.memberId,
    input,
  });
  const param = actorBoundInboxRetryPathSchema.parse({
    workspaceId: expected.workspaceId,
    conversationId: expected.conversationId,
    messageId,
  });
  assert();
  const route =
    client.request(live).api.workspaces[':workspaceId'].inbox.conversations[':conversationId'];
  const response = await route.messages[':messageId'].retry['actor-bound']
    .$post({ param, json }, { init: { signal, cache: 'no-store' } })
    .catch((error: unknown) => throwTransport(error, live));
  const answer = await responseBody(response, live, actorBoundInboxRetryResponseSchema);
  assert();
  attest(expected, answer);
  if (Number(response.status) !== 202 || !sameUuid(answer.result.id, messageId)) mismatch();
  return answer;
}
