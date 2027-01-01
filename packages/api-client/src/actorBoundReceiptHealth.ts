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
type ReceiptHealthRpc = ReturnType<typeof hc<ActorBoundReceiptHealthAppType>>;
export type ActorBoundReceiptHealthClient = Readonly<{
  request: (assertCurrent: () => void) => { rpc: ReceiptHealthRpc; isCurrent: () => boolean };
}>;
export function createActorBoundReceiptHealthClient(
  baseUrl: string,
  options: ApiClientOptions = {}
): ActorBoundReceiptHealthClient {
  const underlying = options.fetch ?? fetch;
  const auth = options.auth ? { ...options.auth } : undefined;
  return Object.freeze({
    request(assertCallerCurrent: () => void) {
      assertCallerCurrent();
      let rootCurrent: (() => boolean) | undefined;
      try {
        rootCurrent = auth?.captureRequestCurrent?.();
      } catch {
        throw new ReceiptHealthAttemptRetiredError();
      }
      const isCurrent = () => {
        try {
          assertCallerCurrent();
          return !auth?.captureRequestCurrent || rootCurrent?.() === true;
        } catch {
          return false;
        }
      };
      const assertCurrent = () => {
        if (!isCurrent()) throw new ReceiptHealthAttemptRetiredError();
      };
      assertCurrent();
      const guardedFetch: typeof fetch = (input, init) => {
        assertCurrent();
        return underlying(input, init);
      };
      const transport = auth
        ? createAuthenticatedFetch(
            {
              ...auth,
              captureRequestCurrent: () => isCurrent,
              captureUnauthorized() {
                const captured = auth.captureUnauthorized
                  ? auth.captureUnauthorized()
                  : auth.onUnauthorized;
                return captured
                  ? () => {
                      assertCurrent();
                      return captured();
                    }
                  : undefined;
              },
            },
            guardedFetch
          )
        : guardedFetch;
      const rpc = hc<ActorBoundReceiptHealthAppType>(baseUrl, {
        fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
          try {
            return await transport(input, init);
          } catch (error) {
            assertCurrent();
            throw error;
          }
        },
      });
      return { rpc, isCurrent };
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
  const callerCurrent = () =>
    !signal?.aborted &&
    attempt.client === client &&
    Boolean(userId && sessionId) &&
    attempt.workspaceId === workspaceId &&
    attempt.memberId === memberId &&
    attempt.userId === userId &&
    attempt.sessionId === sessionId &&
    isCurrent(attempt);
  const assertCallerCurrent = () => {
    if (!callerCurrent()) throw new ReceiptHealthAttemptRetiredError();
  };
  const input = actorBoundReceiptHealthRequestSchema.parse({ expectedMemberId: memberId });
  assertCallerCurrent();
  const transport = client.request(assertCallerCurrent);
  const live = transport.isCurrent;
  const assertCurrent = () => {
    if (!live()) throw new ReceiptHealthAttemptRetiredError();
  };
  const response = await transport.rpc.api.workspaces[':workspaceId'].inbox.setup[
    'actor-bound'
  ].$post({ param: { workspaceId }, json: input }, { init: { signal, cache: 'no-store' } });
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
