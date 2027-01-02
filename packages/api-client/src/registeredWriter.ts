import type { RegisteredWriterAppType } from '@repo/api';
import {
  operationRecoveryKindSchema,
  operationRecoveryReconcileRequestSchema,
  registeredWriterAckSchema,
  registeredWriterCommandSchema,
  registeredWriterRequestSchema,
  type OperationRecoveryKind,
  type OperationRecoveryToken,
  type RegisteredWriterAck,
  type RegisteredWriterCommand,
} from '@repo/contracts';
import { hc } from 'hono/client';

import { createAuthenticatedFetch } from './authenticatedFetch';
import type { ApiClientOptions } from './client';
import { ApiError } from './errors';
import {
  OperationRecoveryOpeningRetiredError,
  OperationRecoveryResponseMismatchError,
  OperationRecoveryTransportError,
} from './operationRecovery';

type Rpc = ReturnType<typeof hc<RegisteredWriterAppType>>;
export type RegisteredWriterClient = Readonly<{
  request(assertCurrent: () => void): { rpc: Rpc; isCurrent: () => boolean };
}>;
export type RegisteredWriterOpening = Readonly<{
  client: RegisteredWriterClient;
  workspaceId: string;
  memberId: string;
  userId: string;
  sessionId: string;
  token: Readonly<OperationRecoveryToken>;
  kind: OperationRecoveryKind;
}>;

export function createRegisteredWriterClient(
  baseUrl: string,
  options: ApiClientOptions = {}
): RegisteredWriterClient {
  const auth = options.auth ? { ...options.auth } : undefined;
  const underlying = options.fetch ?? fetch;
  return Object.freeze({
    request(assertOpeningCurrent: () => void) {
      assertOpeningCurrent();
      let upstream: (() => boolean) | undefined;
      try {
        upstream = auth?.captureRequestCurrent?.();
      } catch {
        throw new OperationRecoveryOpeningRetiredError();
      }
      // Registered writes require an explicit root authentication lease, even in synthetic tests.
      const isCurrent = () => {
        try {
          assertOpeningCurrent();
          return upstream?.() === true;
        } catch {
          return false;
        }
      };
      const assertCurrent = () => {
        if (!isCurrent()) throw new OperationRecoveryOpeningRetiredError();
      };
      assertCurrent();
      if (!auth) throw new OperationRecoveryOpeningRetiredError();
      const guarded: typeof fetch = (input, init) => {
        assertCurrent();
        return underlying(input, init);
      };
      const transport = createAuthenticatedFetch(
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
        guarded
      );
      const rpc = hc<RegisteredWriterAppType>(baseUrl, {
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

/** Single attempt, private acknowledgement only. Never replay, retry, fence, or clear a local slot. */
export async function dispatchRegisteredWriter(
  client: RegisteredWriterClient,
  opening: RegisteredWriterOpening,
  isCurrent: (opening: RegisteredWriterOpening) => boolean,
  command: RegisteredWriterCommand,
  { signal }: { signal?: AbortSignal } = {}
): Promise<RegisteredWriterAck> {
  const { workspaceId, memberId, userId, sessionId, token, kind } = opening;
  const { operationId, fingerprint } = token;
  const live = () => {
    try {
      return (
        !signal?.aborted &&
        opening.client === client &&
        opening.workspaceId === workspaceId &&
        opening.memberId === memberId &&
        opening.userId === userId &&
        opening.sessionId === sessionId &&
        Boolean(sessionId.trim()) &&
        opening.token === token &&
        token.operationId === operationId &&
        token.fingerprint === fingerprint &&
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
  // Parse into a private snapshot before credentials or a deferred network call.
  const parsedCommand = registeredWriterCommandSchema.safeParse(command);
  if (!parsedCommand.success || parsedCommand.data.kind !== operationRecoveryKindSchema.parse(kind))
    throw new OperationRecoveryResponseMismatchError();
  const parsed = registeredWriterRequestSchema.safeParse({
    ...parsedCommand.data,
    operationId,
    fingerprint,
    expectedMemberId: memberId,
  });
  if (!parsed.success) throw new OperationRecoveryResponseMismatchError();
  const guard = client.request(assertCurrent);
  const current = () => live() && guard.isCurrent();
  const response = await guard.rpc.api.workspaces[':workspaceId'][
    'operation-recovery'
  ].dispatch.$post(
    { param: { workspaceId }, json: parsed.data },
    { init: { signal, cache: 'no-store' } }
  );
  function assertResponseCurrent() {
    if (current()) return;
    // Preserve only a concrete refusal status for the original actor's latch.
    if ([401, 403, 404].includes(response.status))
      throw new ApiError(response.status, 'unknown_error', 'Request failed');
    throw new OperationRecoveryOpeningRetiredError();
  }
  assertResponseCurrent();
  if (!response.ok)
    throw new ApiError(
      response.status,
      'unknown_error',
      'Registered writer request failed; retain the token.'
    );
  const cache =
    response.headers
      .get('cache-control')
      ?.toLowerCase()
      .split(',')
      .map((part) => part.trim()) ?? [];
  if (response.status !== 200 || !cache.includes('private') || !cache.includes('no-store'))
    throw new OperationRecoveryResponseMismatchError();
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    assertResponseCurrent();
    throw new OperationRecoveryResponseMismatchError();
  }
  assertResponseCurrent();
  const ack = registeredWriterAckSchema.safeParse(body);
  if (
    !ack.success ||
    ack.data.operationId !== operationId ||
    ack.data.fingerprint !== fingerprint ||
    ack.data.workspaceId !== workspaceId ||
    ack.data.memberId !== memberId ||
    ack.data.kind !== kind
  )
    throw new OperationRecoveryResponseMismatchError();
  assertResponseCurrent();
  return ack.data;
}
