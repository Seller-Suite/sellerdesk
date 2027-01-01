import type { ActorBoundReceiptHealthAppType } from '@repo/api';
import {
  actorBoundReceiptHealthRequestSchema,
  actorBoundReceiptHealthResponseSchema,
  type ActorBoundReceiptHealthResponse,
} from '@repo/contracts';
import { hc } from 'hono/client';

import { createAuthenticatedFetch } from './authenticatedFetch';
import type { ApiClientOptions } from './client';
import { ApiError, toApiError } from './errors';

/** Staged transport identity; each request uses a new exact dispatch guard, including after the
 * authenticated transport's asynchronous native-cookie acquisition. No actual app binding exists. */
export type ActorBoundReceiptHealthClient = Readonly<{
  request: (assertCurrent: () => void) => ReturnType<typeof hc<ActorBoundReceiptHealthAppType>>;
}>;
export function createActorBoundReceiptHealthClient(
  baseUrl: string,
  options: ApiClientOptions = {}
): ActorBoundReceiptHealthClient {
  const underlying = options.fetch ?? fetch;
  const auth = options.auth ? { ...options.auth } : undefined;
  return Object.freeze({
    request(assertCurrent: () => void) {
      const guardedFetch: typeof fetch = (input, init) => {
        assertCurrent();
        return underlying(input, init);
      };
      return hc<ActorBoundReceiptHealthAppType>(baseUrl, {
        // A request-local wrapper is deliberately not a global 401 coalescer. The future
        // host must bind its real original-dispatch auth recheck (F) before activation.
        fetch: auth
          ? createAuthenticatedFetch(
              {
                ...auth,
                onUnauthorized: () => {
                  assertCurrent();
                  return auth.onUnauthorized?.();
                },
              },
              guardedFetch
            )
          : guardedFetch,
      });
    },
  });
}

/** An opaque local current opening proof passed by the future host. Session identity is local only;
 * the server response independently attests member and workspace, never a fabricated session ID. */
export type ReceiptHealthReadAttempt = Readonly<{
  client: ActorBoundReceiptHealthClient;
  workspaceId: string;
  memberId: string;
  userId: string;
  sessionId: string;
}>;

export const RECEIPT_HEALTH_ACTOR_MISMATCH = 'response_actor_mismatch';
export class ReceiptHealthAttemptRetiredError extends Error {
  constructor() {
    super('Readiness attempt retired.');
    this.name = 'ReceiptHealthAttemptRetiredError';
  }
}

export async function readActorBoundReceiptHealth(
  client: ActorBoundReceiptHealthClient,
  attempt: ReceiptHealthReadAttempt,
  isCurrent: (attempt: ReceiptHealthReadAttempt) => boolean,
  { signal }: { signal?: AbortSignal } = {}
): Promise<ActorBoundReceiptHealthResponse> {
  // Snapshot exact attempt fields before dispatch, then check this captured attempt on both sides.
  const { workspaceId, memberId, userId, sessionId } = attempt;
  const live = () =>
    !signal?.aborted &&
    attempt.client === client &&
    Boolean(userId && sessionId) &&
    attempt.workspaceId === workspaceId &&
    attempt.memberId === memberId &&
    attempt.userId === userId &&
    attempt.sessionId === sessionId &&
    isCurrent(attempt);
  const assertCurrent = () => {
    if (!live()) throw new ReceiptHealthAttemptRetiredError();
  };
  const input = actorBoundReceiptHealthRequestSchema.parse({ expectedMemberId: memberId });
  assertCurrent();
  const response = await client
    .request(assertCurrent)
    .api.workspaces[':workspaceId'].inbox.setup['actor-bound'].$post(
      { param: { workspaceId }, json: input },
      { init: { signal, cache: 'no-store' } }
    );
  // A retired private response must not be decoded. Preserve only the concrete refusal status
  // for the outer same-auth latch; the retired body/code/message/fields remain unread.
  const throwRetired = (): never => {
    if ([401, 403, 404].includes(response.status)) {
      throw new ApiError(response.status, 'unknown_error', 'Request failed');
    }
    throw new ReceiptHealthAttemptRetiredError();
  };
  if (!live()) throwRetired();
  if (!response.ok) {
    try {
      const error = await toApiError(response);
      if (!live()) throwRetired();
      throw error;
    } catch (error) {
      if (!live()) throwRetired();
      throw error;
    }
  }
  if (response.status !== 200) {
    throw new ApiError(
      502,
      RECEIPT_HEALTH_ACTOR_MISMATCH,
      'The readiness response did not match the request.'
    );
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    if (!live()) throwRetired();
    throw error;
  }
  assertCurrent();
  const snapshot = actorBoundReceiptHealthResponseSchema.parse(body);
  assertCurrent();
  if (snapshot.memberId !== memberId || snapshot.health.workspaceId !== workspaceId) {
    throw new ApiError(
      502,
      RECEIPT_HEALTH_ACTOR_MISMATCH,
      'The readiness response did not match the request.'
    );
  }
  return snapshot;
}
