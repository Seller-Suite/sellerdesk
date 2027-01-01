import type { QuickReplyReadAppType } from '@repo/api';
import {
  quickReplyReadRequestSchema,
  quickReplyReadResponseSchema,
  type Permission,
  type QuickReplyReadResponse,
} from '@repo/contracts';
import { hc } from 'hono/client';

import { createAuthenticatedFetch } from './authenticatedFetch';
import type { ApiClientOptions } from './client';
import { ApiError, toApiError } from './errors';

export type QuickReplyReadClient = Readonly<{
  request: (assertCurrent: () => void) => ReturnType<typeof hc<QuickReplyReadAppType>>;
}>;
export type QuickReplyReadAttempt = Readonly<{
  client: QuickReplyReadClient;
  workspaceId: string;
  userId: string;
  sessionId: string;
  memberId: string;
  permissions: readonly Permission[];
  isCurrent: () => boolean;
}>;

/** The canonical owner supplies its actual auth options, never an invented cookie or session. */
export function createQuickReplyReadClient(
  baseUrl: string,
  options: ApiClientOptions = {}
): QuickReplyReadClient {
  const underlying = options.fetch ?? fetch;
  const auth = options.auth ? { ...options.auth } : undefined;
  return Object.freeze({
    request(assertCurrent: () => void) {
      const guardedFetch: typeof fetch = (input, init) => {
        assertCurrent();
        return underlying(input, init);
      };
      return hc<QuickReplyReadAppType>(baseUrl, {
        fetch: auth ? createAuthenticatedFetch(auth, guardedFetch) : guardedFetch,
      });
    },
  });
}

export class QuickReplyReadRetired extends Error {
  constructor() {
    super('Quick reply opening retired.');
    this.name = 'QuickReplyReadRetired';
  }
}

/** Body-only search with exact attestation and an immediate credential-bound dispatch guard. */
export async function listQuickReplies(
  attempt: QuickReplyReadAttempt,
  filters: { search?: string; cursor?: string; limit?: number } = {},
  signal?: AbortSignal
): Promise<QuickReplyReadResponse> {
  const { client, workspaceId, userId, sessionId, memberId, isCurrent } = attempt;
  const fingerprint = [...attempt.permissions].sort().join(',');
  const live = () =>
    !signal?.aborted &&
    Boolean(sessionId) &&
    attempt.client === client &&
    attempt.workspaceId === workspaceId &&
    attempt.userId === userId &&
    attempt.sessionId === sessionId &&
    attempt.memberId === memberId &&
    attempt.isCurrent === isCurrent &&
    [...attempt.permissions].sort().join(',') === fingerprint &&
    isCurrent() &&
    attempt.permissions.includes('inbox.read');
  const assertCurrent = () => {
    if (!live()) throw new QuickReplyReadRetired();
  };
  assertCurrent();
  const json = quickReplyReadRequestSchema.parse({
    ...filters,
    expectedUserId: userId,
    expectedMemberId: memberId,
    expectedSessionId: sessionId,
  });
  const response = await client
    .request(assertCurrent)
    .api.workspaces[':workspaceId']['quick-replies'].search.$post(
      { param: { workspaceId }, json },
      { init: { signal, cache: 'no-store' } }
    );
  function retired(): never {
    if ([401, 403, 404].includes(response.status))
      throw new ApiError(response.status, 'unknown_error', 'Request failed');
    throw new QuickReplyReadRetired();
  }
  if (!live()) retired();
  if (!response.ok) {
    const error = await toApiError(response);
    if (!live()) retired();
    throw error;
  }
  if (response.status !== 200) throw new Error('Quick reply response mismatch.');
  let raw: unknown;
  try {
    raw = await response.json();
  } catch (error) {
    if (!live()) retired();
    throw error;
  }
  assertCurrent();
  const result = quickReplyReadResponseSchema.parse(raw);
  assertCurrent();
  if (
    result.workspaceId !== workspaceId ||
    result.userId !== userId ||
    result.memberId !== memberId ||
    result.sessionId !== sessionId ||
    [...result.permissions].sort().join(',') !== fingerprint ||
    result.items.length > json.limit ||
    new Set(result.items.map((item) => item.id)).size !== result.items.length ||
    (result.nextCursor !== null &&
      (result.items.length !== json.limit ||
        result.nextCursor !== result.items[result.items.length - 1]?.shortcut)) ||
    result.items.some((item) => item.shortcut === json.cursor)
  )
    throw new Error('Quick reply response mismatch.');
  return result;
}
