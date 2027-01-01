import {
  CUSTOMER_NOTES_ROUTE,
  CUSTOMER_NOTES_SEGMENT,
  customerNotesPageSchema,
  customerNotesPathSchema,
  customerNotesRequestSchema,
  type CustomerNotesPage,
} from '@repo/contracts';

import { createAuthenticatedFetch } from './authenticatedFetch';
import type { ApiClientOptions } from './client';
import { ApiError } from './errors';

const FAILED = 'Customer notes request failed.';

export type CustomerNotesClient = Readonly<{
  baseUrl: string;
  request: (isCurrent: () => boolean) => typeof fetch;
}>;

export type CustomerNotesAttempt = Readonly<{
  client: CustomerNotesClient;
  workspaceId: string;
  customerId: string;
  userId: string;
  memberId: string;
  sessionId: string;
}>;

export class CustomerNotesAttemptRetiredError extends Error {
  constructor() {
    super('Customer notes attempt retired.');
    this.name = 'CustomerNotesAttemptRetiredError';
  }
}

/** Typed contract transport until the separate integration mounts the Hono router in AppType. */
export function createCustomerNotesClient(
  baseUrl: string,
  options: ApiClientOptions = {}
): CustomerNotesClient {
  const underlying = options.fetch ?? fetch;
  const auth = options.auth ? { ...options.auth } : undefined;
  return Object.freeze({
    baseUrl: baseUrl.replace(/\/+$/, ''),
    request(isCurrent: () => boolean) {
      const guardedFetch: typeof fetch = (input, init) => {
        if (!isCurrent()) throw new CustomerNotesAttemptRetiredError();
        return underlying(input, init);
      };
      return auth
        ? createAuthenticatedFetch(
            {
              ...auth,
              captureRequestCurrent() {
                const current = auth.captureRequestCurrent?.();
                return () => isCurrent() && (!auth.captureRequestCurrent || current?.() === true);
              },
              onUnauthorized: () => {
                if (!isCurrent()) return undefined;
                return auth.onUnauthorized?.();
              },
            },
            guardedFetch
          )
        : guardedFetch;
    },
  });
}

/** A private read bound to a never-reused opening. No retry, cache, query params or raw errors. */
export async function readCustomerNotes(
  client: CustomerNotesClient,
  attempt: CustomerNotesAttempt,
  isCurrent: (attempt: CustomerNotesAttempt) => boolean,
  { signal, cursor }: { signal?: AbortSignal; cursor?: string } = {}
): Promise<CustomerNotesPage> {
  const { workspaceId, customerId, memberId, userId, sessionId } = attempt;
  const live = () =>
    !signal?.aborted &&
    attempt.client === client &&
    Boolean(sessionId) &&
    isCurrent(attempt) &&
    attempt.workspaceId === workspaceId &&
    attempt.customerId === customerId &&
    attempt.memberId === memberId &&
    attempt.userId === userId &&
    attempt.sessionId === sessionId;
  const assertCurrent = () => {
    if (!live()) throw new CustomerNotesAttemptRetiredError();
  };
  assertCurrent();
  const path = customerNotesPathSchema.parse({ workspaceId, customerId });
  const body = customerNotesRequestSchema.parse({
    expectedMemberId: memberId,
    expectedUserId: userId,
    ...(cursor === undefined ? {} : { cursor }),
  });
  let response: Response;
  try {
    response = await client.request(live)(
      `${client.baseUrl}/api/workspaces/${path.workspaceId}/${CUSTOMER_NOTES_ROUTE}/${path.customerId}/${CUSTOMER_NOTES_SEGMENT}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        cache: 'no-store',
        signal,
      }
    );
  } catch (error) {
    assertCurrent();
    throw error;
  }
  // A real late refusal retains only its status for the captured authority latch.
  if (!response.ok) {
    if ([401, 403, 404].includes(response.status))
      throw new ApiError(response.status, 'unknown_error', FAILED);
    assertCurrent();
    throw new ApiError(response.status, 'unknown_error', FAILED);
  }
  assertCurrent();
  if (
    response.status !== 200 ||
    !response.headers
      .get('Cache-Control')
      ?.toLowerCase()
      .split(',')
      .some((part) => part.trim() === 'no-store')
  )
    throw new ApiError(502, 'response_actor_mismatch', FAILED);
  let raw: unknown;
  try {
    raw = await response.json();
  } catch {
    assertCurrent();
    throw new ApiError(502, 'response_actor_mismatch', FAILED);
  }
  assertCurrent();
  const result = customerNotesPageSchema.safeParse(raw);
  if (
    !result.success ||
    result.data.workspaceId.toLowerCase() !== workspaceId.toLowerCase() ||
    result.data.customerId.toLowerCase() !== customerId.toLowerCase() ||
    result.data.memberId.toLowerCase() !== memberId.toLowerCase() ||
    (cursor !== undefined && result.data.nextCursor === cursor)
  )
    throw new ApiError(502, 'response_actor_mismatch', FAILED);
  assertCurrent();
  return result.data;
}
