import {
  inboxConversationsPageSchema,
  inboxConversationsRequestSchema,
  type InboxConversationsPage,
  type InboxConversationsRequest,
} from '@repo/contracts';

import type { ApiClient } from './client';
import { toApiError } from './errors';

/**
 * Reads one authorized page of this workspace's conversations. The request is validated strictly before
 * it is sent (unknown or P1 filters never reach the wire), the workspace comes only from the path, the
 * cache is bypassed, and a non-success response throws an ApiError.
 *
 * Known limit: the list route is GET-only, so a search text `q` travels in the query string. Moving it to
 * a request body (as the customer directory does) needs a backend change and is a security follow-up.
 */
export async function listInboxConversations(
  client: ApiClient,
  workspaceId: string,
  request: InboxConversationsRequest = {},
  { signal }: { signal?: AbortSignal } = {}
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
    { init: { signal, cache: 'no-store' } }
  );
  if (!response.ok) {
    throw await toApiError(response);
  }
  return inboxConversationsPageSchema.parse(await response.json());
}
