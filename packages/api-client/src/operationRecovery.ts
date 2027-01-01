import type { OperationRecoveryAppType } from '@repo/api';
import {
  API_ERROR_CODES,
  operationRecoveryKindSchema,
  operationRecoveryPrepareRequestSchema,
  operationRecoveryReconcileRequestSchema,
  operationRecoveryResponseSchema,
  operationRecoveryTokenSchema,
  type OperationRecoveryKind,
  type OperationRecoveryResponse,
  type OperationRecoveryToken,
} from '@repo/contracts';
import { hc } from 'hono/client';

import { createAuthenticatedFetch } from './authenticatedFetch';
import type { ApiClientOptions } from './client';
import { ApiError, toApiError } from './errors';

type Rpc = ReturnType<typeof hc<OperationRecoveryAppType>>;
type RequestGuard = { rpc: Rpc; isCurrent: () => boolean };

export type OperationRecoveryClient = Readonly<{
  request: (assertOpeningCurrent: () => void) => RequestGuard;
}>;

/** One exact host opening, not a persisted credential or another actor's session. */
export type OperationRecoveryOpening = Readonly<{
  client: OperationRecoveryClient;
  workspaceId: string;
  memberId: string;
  userId: string;
  sessionId: string;
  token: Readonly<OperationRecoveryToken>;
  /** Prepare needs kind; a device-only restored token can ask for its server-attested kind. */
  kind?: OperationRecoveryKind;
}>;
type IsCurrent = (opening: OperationRecoveryOpening) => boolean;
type Options = { signal?: AbortSignal };

export class OperationRecoveryOpeningRetiredError extends Error {
  constructor() {
    super('Operation recovery opening retired.');
    this.name = 'OperationRecoveryOpeningRetiredError';
  }
}
export class OperationRecoveryTransportError extends Error {
  constructor() {
    super(
      'Operation recovery request failed; retain the token until an authorized check succeeds.'
    );
    this.name = 'OperationRecoveryTransportError';
  }
}
export class OperationRecoveryResponseMismatchError extends Error {
  constructor() {
    super('Operation recovery response did not match the current request.');
    this.name = 'OperationRecoveryResponseMismatchError';
  }
}

/**
 * Staged request-local transport; never creates, mutates, replays or clears a device token.
 * Both the captured root auth authority and caller opening are checked before credentials,
 * immediately before fetch, and while the private response is decoded.
 */
export function createOperationRecoveryClient(
  baseUrl: string,
  options: ApiClientOptions = {}
): OperationRecoveryClient {
  const underlying = options.fetch ?? fetch;
  const auth = options.auth ? { ...options.auth } : undefined;
  return Object.freeze({
    request(assertOpeningCurrent: () => void) {
      assertOpeningCurrent();
      let upstream: (() => boolean) | undefined;
      try {
        upstream = auth?.captureRequestCurrent?.();
      } catch {
        throw new OperationRecoveryOpeningRetiredError();
      }
      const isCurrent = () => {
        try {
          assertOpeningCurrent();
          return !auth?.captureRequestCurrent || upstream?.() === true;
        } catch {
          return false;
        }
      };
      const assertCurrent = () => {
        if (!isCurrent()) throw new OperationRecoveryOpeningRetiredError();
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
      const rpc = hc<OperationRecoveryAppType>(baseUrl, {
        fetch: (input: RequestInfo | URL, init?: RequestInit) =>
          Promise.resolve()
            .then(() => transport(input, init))
            .catch(() => {
              assertCurrent();
              throw new OperationRecoveryTransportError();
            }),
      });
      return { rpc, isCurrent };
    },
  });
}

/** Bind exact local identity/token values and the monotonic host authority to this attempt. */
function guard(
  client: OperationRecoveryClient,
  opening: OperationRecoveryOpening,
  isCurrent: IsCurrent,
  signal?: AbortSignal
) {
  const { workspaceId, memberId, userId, sessionId, token, kind } = opening;
  const { operationId, fingerprint } = token;
  const live = () => {
    try {
      return (
        !signal?.aborted &&
        opening.client === client &&
        Boolean(sessionId.trim()) &&
        opening.workspaceId === workspaceId &&
        opening.memberId === memberId &&
        opening.userId === userId &&
        opening.sessionId === sessionId &&
        opening.token === token &&
        opening.token.operationId === operationId &&
        opening.token.fingerprint === fingerprint &&
        opening.kind === kind &&
        isCurrent(opening)
      );
    } catch {
      return false;
    }
  };
  const assertCurrent = () => {
    if (!live()) throw new OperationRecoveryOpeningRetiredError();
  };
  assertCurrent();
  const idSchema = operationRecoveryReconcileRequestSchema.shape.expectedMemberId;
  if (
    ![workspaceId, memberId, userId].every(
      (id) => idSchema.safeParse(id).success && id === id.toLowerCase()
    )
  )
    throw new OperationRecoveryResponseMismatchError();
  const parsed = operationRecoveryTokenSchema.parse(token);
  const expectedKind = kind === undefined ? undefined : operationRecoveryKindSchema.parse(kind);
  const request = operationRecoveryReconcileRequestSchema.parse({
    ...parsed,
    expectedMemberId: memberId,
  });
  const transport = client.request(assertCurrent);
  const current = () => live() && transport.isCurrent();
  return {
    workspaceId,
    memberId,
    request,
    expectedKind,
    current,
    rpc: transport.rpc,
    init: { signal, cache: 'no-store' as const },
  };
}

type Guard = ReturnType<typeof guard>;
type TypedResponse = {
  status: number;
  ok: boolean;
  headers: Headers;
  json(): Promise<unknown>;
};

const refusalStatuses = [401, 403, 404];
const safeErrorCodes = new Set<string>([
  API_ERROR_CODES.UNAUTHORIZED,
  API_ERROR_CODES.FORBIDDEN,
  API_ERROR_CODES.WORKSPACE_NOT_FOUND,
  API_ERROR_CODES.MALFORMED_REQUEST,
  API_ERROR_CODES.VALIDATION_FAILED,
  API_ERROR_CODES.SERVICE_UNAVAILABLE,
  API_ERROR_CODES.IDEMPOTENCY_CONFLICT,
  API_ERROR_CODES.PAYLOAD_TOO_LARGE,
  API_ERROR_CODES.INTERNAL_ERROR,
  'http_error',
]);

/** Retired data cannot authorize clearance; only concrete late access status may reach its old latch. */
function retiredResponse(response: TypedResponse): never {
  if (refusalStatuses.includes(response.status))
    throw new ApiError(response.status, 'unknown_error', 'Request failed');
  throw new OperationRecoveryOpeningRetiredError();
}

/** Strict status, privacy headers, schema, token, workspace and original member attestation. */
async function readResult(
  response: TypedResponse,
  attempt: Guard
): Promise<OperationRecoveryResponse> {
  if (!attempt.current()) retiredResponse(response);
  if (!response.ok) {
    let error: unknown;
    try {
      error = await toApiError(response);
    } catch (thrown) {
      error = thrown;
    }
    if (!attempt.current()) retiredResponse(response);
    if (error instanceof ApiError) {
      // Stable safe code only; never forward server-supplied body text or fields.
      throw new ApiError(
        response.status,
        safeErrorCodes.has(error.code) ? error.code : 'unknown_error',
        'Operation recovery request failed.'
      );
    }
    throw new ApiError(response.status, 'unknown_error', 'Operation recovery request failed.');
  }
  if (response.status !== 200) throw new OperationRecoveryResponseMismatchError();
  const cache =
    response.headers
      .get('cache-control')
      ?.toLowerCase()
      .split(',')
      .map((part) => part.trim()) ?? [];
  if (!cache.includes('private') || !cache.includes('no-store'))
    throw new OperationRecoveryResponseMismatchError();
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    if (!attempt.current()) retiredResponse(response);
    throw new OperationRecoveryResponseMismatchError();
  }
  if (!attempt.current()) retiredResponse(response);
  const result = operationRecoveryResponseSchema.safeParse(body);
  if (!attempt.current()) retiredResponse(response);
  if (!result.success) throw new OperationRecoveryResponseMismatchError();
  const parsed = result.data;
  if (
    parsed.operationId !== attempt.request.operationId ||
    parsed.fingerprint !== attempt.request.fingerprint ||
    (parsed.status !== 'unknown' &&
      (parsed.workspaceId !== attempt.workspaceId ||
        parsed.memberId !== attempt.memberId ||
        (attempt.expectedKind !== undefined && parsed.kind !== attempt.expectedKind)))
  )
    throw new OperationRecoveryResponseMismatchError();
  return parsed;
}

/** Explicit pre-dispatch registration: requires exact kind; unknown is not admission to write. */
export async function prepareOperationRecovery(
  client: OperationRecoveryClient,
  opening: OperationRecoveryOpening,
  isCurrent: IsCurrent,
  { signal }: Options = {}
): Promise<OperationRecoveryResponse> {
  const attempt = guard(client, opening, isCurrent, signal);
  const json = operationRecoveryPrepareRequestSchema.parse({
    ...attempt.request,
    kind: attempt.expectedKind,
  });
  const response = await attempt.rpc.api.workspaces[':workspaceId'][
    'operation-recovery'
  ].prepare.$post({ param: { workspaceId: attempt.workspaceId }, json }, { init: attempt.init });
  return readResult(response, attempt);
}

/** Passive body-only status check. Never retries or creates an operation. */
export async function readOperationRecoveryStatus(
  client: OperationRecoveryClient,
  opening: OperationRecoveryOpening,
  isCurrent: IsCurrent,
  { signal }: Options = {}
): Promise<OperationRecoveryResponse> {
  const attempt = guard(client, opening, isCurrent, signal);
  const response = await attempt.rpc.api.workspaces[':workspaceId'][
    'operation-recovery'
  ].status.$post(
    { param: { workspaceId: attempt.workspaceId }, json: attempt.request },
    { init: attempt.init }
  );
  return readResult(response, attempt);
}

/** An explicit fence request; unknown/pending/refusal must not be treated as a cleared token. */
export async function fenceOperationRecovery(
  client: OperationRecoveryClient,
  opening: OperationRecoveryOpening,
  isCurrent: IsCurrent,
  { signal }: Options = {}
): Promise<OperationRecoveryResponse> {
  const attempt = guard(client, opening, isCurrent, signal);
  const response = await attempt.rpc.api.workspaces[':workspaceId'][
    'operation-recovery'
  ].fence.$post(
    { param: { workspaceId: attempt.workspaceId }, json: attempt.request },
    { init: attempt.init }
  );
  return readResult(response, attempt);
}
