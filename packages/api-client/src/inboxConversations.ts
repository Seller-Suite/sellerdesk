import {
  inboxConversationsPageSchema,
  inboxConversationsRequestSchema,
  type InboxConversationsPage,
  type InboxConversationsRequest,
} from '@repo/contracts';

import type { ApiClient } from './client';
import { ApiError, toApiError } from './errors';

/** Request header naming the member the client selected; the server refuses a read for any other member. */
export const EXPECTED_MEMBER_HEADER = 'X-Expected-Member-Id';

/**
 * Reads one authorized page of this workspace's conversations. The request is validated strictly before
 * it is sent (unknown or P1 filters never reach the wire), the workspace comes only from the path, the
 * cache is bypassed, and a non-success response throws an ApiError.
 *
 * Known limit: the list route is GET-only, so a search text `q` travels in the query string. Moving it to
 * a request body (as the customer directory does) needs a backend change and is a security follow-up.
 *
 * With `expectedMemberId` the request names the member the client selected and the answer must come back for that same member;
 * a page for any other member is refused as a workspace not found, exactly as the server refuses it. Without it nothing changes.
 */
export async function listInboxConversations(
  client: ApiClient,
  workspaceId: string,
  request: InboxConversationsRequest = {},
  {
    signal,
    expectedMemberId,
    isCurrent,
  }: { signal?: AbortSignal; expectedMemberId?: string; isCurrent?: () => boolean } = {}
): Promise<InboxConversationsPage> {
  const { limit, cursor, tab, q, channelId, from, to } =
    inboxConversationsRequestSchema.parse(request);
  const response = await client.api.workspaces[':workspaceId'].inbox.conversations.$get(
    {
      param: { workspaceId },
      query: {
        limit: String(limit),
        ...(cursor ? { cursor } : {}),
        ...(tab ? { tab } : {}),
        ...(q ? { q } : {}),
        ...(channelId ? { channelId } : {}),
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
      },
    },
    {
      ...(expectedMemberId ? { headers: { [EXPECTED_MEMBER_HEADER]: expectedMemberId } } : {}),
      init: { signal, cache: 'no-store' },
    }
  );
  // Preserve the existing failure envelope classification. The authenticated
  // transport already strips retired refusal bodies; only successful bodies need
  // this extra input-generation/decode guard.
  if (!response.ok) {
    throw await toApiError(response);
  }
  const assertCurrent = () => {
    if (signal?.aborted || isCurrent?.() === false) {
      const error = new Error('Inbox read retired.');
      error.name = 'AbortError';
      throw error;
    }
  };
  assertCurrent();
  let page: InboxConversationsPage;
  try {
    const raw: unknown = await response.json();
    assertCurrent();
    page = inboxConversationsPageSchema.parse(raw);
  } catch (error) {
    assertCurrent();
    throw error;
  }
  if (
    expectedMemberId &&
    page.counts.currentMemberId.toLowerCase() !== expectedMemberId.toLowerCase()
  )
    throw new ApiError(404, 'workspace_not_found', 'Workspace not found.');
  return page;
}
