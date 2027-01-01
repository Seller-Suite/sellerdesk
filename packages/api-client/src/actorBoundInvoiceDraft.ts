import type { ActorBoundInvoiceDraftAppType } from '@repo/api';
import {
  actorBoundInvoiceDraftPathSchema,
  actorBoundInvoiceDraftRequestSchema,
  actorBoundInvoiceDraftResponseSchema,
  type ActorBoundInvoiceDraftResponse,
} from '@repo/contracts';
import { hc } from 'hono/client';

import { createAuthenticatedFetch } from './authenticatedFetch';
import type { ApiClientOptions } from './client';
import { ApiError, toApiError } from './errors';

export type ActorBoundInvoiceDraftClient = Readonly<{
  request: (assertCurrent: () => void) => ReturnType<typeof hc<ActorBoundInvoiceDraftAppType>>;
}>;

/** Staged client, with a captured dispatch guard checked again after native credential acquisition. */
export function createActorBoundInvoiceDraftClient(
  baseUrl: string,
  options: ApiClientOptions = {}
): ActorBoundInvoiceDraftClient {
  const underlying = options.fetch ?? fetch;
  const auth = options.auth ? { ...options.auth } : undefined;
  return Object.freeze({
    request(assertCurrent: () => void) {
      /** Inspects exact opening before a transport can send any private request. */
      const guardedFetch: typeof fetch = (input, init) => {
        assertCurrent();
        return underlying(input, init);
      };
      return hc<ActorBoundInvoiceDraftAppType>(baseUrl, {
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

export type InvoiceDraftReadAttempt = Readonly<{
  client: ActorBoundInvoiceDraftClient;
  workspaceId: string;
  memberId: string;
  orderId: string;
  userId: string;
  sessionId: string;
}>;

export class InvoiceDraftAttemptRetiredError extends Error {
  constructor() {
    super('Invoice draft attempt retired.');
    this.name = 'InvoiceDraftAttemptRetiredError';
  }
}

/** Reads only an internally previewable draft for one exact opening. A retired body is never
 * used; preserve only real refusal status so the caller can latch it for the captured actor. */
export async function readActorBoundInvoiceDraft(
  client: ActorBoundInvoiceDraftClient,
  attempt: InvoiceDraftReadAttempt,
  isCurrent: (attempt: InvoiceDraftReadAttempt) => boolean,
  { signal }: { signal?: AbortSignal } = {}
): Promise<ActorBoundInvoiceDraftResponse> {
  const { workspaceId, memberId, orderId, userId, sessionId } = attempt;
  const live = () =>
    !signal?.aborted &&
    attempt.client === client &&
    Boolean(userId && sessionId) &&
    attempt.workspaceId === workspaceId &&
    attempt.memberId === memberId &&
    attempt.orderId === orderId &&
    attempt.userId === userId &&
    attempt.sessionId === sessionId &&
    isCurrent(attempt);
  const assertCurrent = () => {
    if (!live()) throw new InvoiceDraftAttemptRetiredError();
  };
  assertCurrent();
  const json = actorBoundInvoiceDraftRequestSchema.parse({ expectedMemberId: memberId });
  const param = actorBoundInvoiceDraftPathSchema.parse({ workspaceId, orderId });
  const response = await client
    .request(assertCurrent)
    .api.workspaces[':workspaceId'].orders[':orderId']['invoice-draft'].$post(
      { param, json },
      { init: { signal, cache: 'no-store' } }
    );
  const throwRetired = (): never => {
    if ([401, 403, 404].includes(response.status))
      throw new ApiError(response.status, 'unknown_error', 'Request failed');
    throw new InvoiceDraftAttemptRetiredError();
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
  if (response.status !== 200)
    throw new ApiError(
      502,
      'response_actor_mismatch',
      'The invoice draft response did not match the request.'
    );
  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    if (!live()) throwRetired();
    throw error;
  }
  assertCurrent();
  const result = actorBoundInvoiceDraftResponseSchema.parse(body);
  assertCurrent();
  if (
    result.memberId !== memberId ||
    result.workspaceId !== workspaceId ||
    result.order.id !== orderId
  )
    throw new ApiError(
      502,
      'response_actor_mismatch',
      'The invoice draft response did not match the request.'
    );
  return result;
}
