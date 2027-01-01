import {
  customerProfileEditPatchSchema,
  customerProfileEditPathSchema,
  customerProfileEditRequestSchema,
  customerProfileEditSnapshotSchema,
  customerProfileReadRequestSchema,
  type CustomerProfileEditPatch,
  type CustomerProfileEditSnapshot,
} from '@repo/contracts';

import { createAuthenticatedFetch } from './authenticatedFetch';
import type { ApiClientOptions } from './client';
import { ApiError, toApiError } from './errors';

export type CustomerProfileEditClient = Readonly<{
  request: (assertCurrent: () => void, path: string, init: RequestInit) => Promise<Response>;
}>;

/** Staged authenticated transport. The current opening is checked after native cookie acquisition. */
export function createCustomerProfileEditClient(
  baseUrl: string,
  options: ApiClientOptions = {}
): CustomerProfileEditClient {
  const underlying = options.fetch ?? fetch;
  const auth = options.auth ? { ...options.auth } : undefined;
  return Object.freeze({
    request(assertCurrent, path, init) {
      const guardedFetch: typeof fetch = (input, request) => {
        assertCurrent();
        return underlying(input, request);
      };
      const transport = auth
        ? createAuthenticatedFetch(
            {
              ...auth,
              captureRequestCurrent() {
                const upstream = auth.captureRequestCurrent?.();
                return () => {
                  try {
                    assertCurrent();
                    return !auth.captureRequestCurrent || upstream?.() === true;
                  } catch {
                    return false;
                  }
                };
              },
              onUnauthorized: () => {
                assertCurrent();
                return auth.onUnauthorized?.();
              },
            },
            guardedFetch
          )
        : guardedFetch;
      return transport(new URL(path, baseUrl), init).catch((error) => {
        assertCurrent();
        throw error;
      });
    },
  });
}

type CustomerProfileEditOpening = Readonly<{
  client: CustomerProfileEditClient;
  workspaceId: string;
  customerId: string;
  memberId: string;
  userId: string;
  sessionId: string;
}>;

export type CustomerProfileReadOpening = CustomerProfileEditOpening;
export type CustomerProfileEditAttempt = CustomerProfileEditOpening &
  Readonly<{ expectedVersion: number }>;

export class CustomerProfileEditRetiredError extends Error {
  constructor() {
    super('Customer profile edit opening retired.');
    this.name = 'CustomerProfileEditRetiredError';
  }
}

/** Sends only the exact authorized opening's versioned patch; a late private response is never decoded. */
export async function saveCustomerProfileEdit(
  client: CustomerProfileEditClient,
  attempt: CustomerProfileEditAttempt,
  patch: CustomerProfileEditPatch,
  isCurrent: (attempt: CustomerProfileEditAttempt) => boolean,
  { signal }: { signal?: AbortSignal } = {}
): Promise<CustomerProfileEditSnapshot> {
  const { workspaceId, customerId, memberId, expectedVersion, userId, sessionId } = attempt;
  const live = () =>
    !signal?.aborted &&
    attempt.client === client &&
    Boolean(userId && sessionId) &&
    attempt.workspaceId === workspaceId &&
    attempt.customerId === customerId &&
    attempt.memberId === memberId &&
    attempt.expectedVersion === expectedVersion &&
    attempt.userId === userId &&
    attempt.sessionId === sessionId &&
    isCurrent(attempt);
  /** Refuses a retained attempt before any transport or body is used. */
  const assertCurrent = () => {
    if (!live()) throw new CustomerProfileEditRetiredError();
  };
  assertCurrent();
  const path = customerProfileEditPathSchema.parse({ workspaceId, customerId });
  const body = customerProfileEditRequestSchema.parse({
    ...customerProfileEditPatchSchema.parse(patch),
    expectedMemberId: memberId,
    expectedUserId: userId,
    expectedVersion,
  });
  const response = await client.request(
    assertCurrent,
    `/api/workspaces/${path.workspaceId}/inbox/customers/${path.customerId}`,
    {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', Accept: 'application/json' },
      cache: 'no-store',
      signal,
      body: JSON.stringify(body),
    }
  );
  const result = await decodeProfile(response, live, assertCurrent);
  if (
    result.workspaceId !== workspaceId ||
    result.customerId !== customerId ||
    result.memberId !== memberId ||
    result.userId !== userId ||
    ![expectedVersion, expectedVersion + 1].includes(result.version) ||
    (body.displayName !== undefined && result.displayName !== body.displayName) ||
    (body.locationLabel !== undefined && result.locationLabel !== body.locationLabel)
  ) {
    throw new ApiError(502, 'response_actor_mismatch', 'Customer update response did not match.');
  }
  return result;
}

async function decodeProfile(response: Response, live: () => boolean, assertCurrent: () => void) {
  /** Preserve only genuine access refusal status from a retired opening, never its private body. */
  const throwRetired = (): never => {
    if ([401, 403, 404].includes(response.status))
      throw new ApiError(response.status, 'unknown_error', 'Request failed.');
    throw new CustomerProfileEditRetiredError();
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
    throw new ApiError(502, 'response_actor_mismatch', 'Customer update response did not match.');
  let decoded: unknown;
  try {
    decoded = await response.json();
  } catch (error) {
    if (!live()) throwRetired();
    throw error;
  }
  assertCurrent();
  const result = customerProfileEditSnapshotSchema.parse(decoded);
  assertCurrent();
  return result;
}

/** Read the exact actor-bound edit snapshot; no version inferred from the directory. */
export async function readCustomerProfileOpening(
  client: CustomerProfileEditClient,
  opening: CustomerProfileReadOpening,
  isCurrent: (opening: CustomerProfileReadOpening) => boolean,
  { signal }: { signal?: AbortSignal } = {}
): Promise<CustomerProfileEditSnapshot> {
  const { workspaceId, customerId, memberId, userId, sessionId } = opening;
  const live = () =>
    !signal?.aborted &&
    opening.client === client &&
    Boolean(sessionId) &&
    opening.workspaceId === workspaceId &&
    opening.customerId === customerId &&
    opening.memberId === memberId &&
    opening.userId === userId &&
    opening.sessionId === sessionId &&
    isCurrent(opening);
  const assertCurrent = () => {
    if (!live()) throw new CustomerProfileEditRetiredError();
  };
  assertCurrent();
  const path = customerProfileEditPathSchema.parse({ workspaceId, customerId });
  const body = customerProfileReadRequestSchema.parse({
    expectedMemberId: memberId,
    expectedUserId: userId,
  });
  const response = await client.request(
    assertCurrent,
    `/api/workspaces/${path.workspaceId}/inbox/customers/${path.customerId}/profile/actor-bound`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', Accept: 'application/json' },
      cache: 'no-store',
      signal,
      body: JSON.stringify(body),
    }
  );
  const result = await decodeProfile(response, live, assertCurrent);
  if (
    result.workspaceId !== workspaceId ||
    result.customerId !== customerId ||
    result.memberId !== memberId ||
    result.userId !== userId
  )
    throw new ApiError(502, 'response_actor_mismatch', 'Customer update response did not match.');
  return result;
}
