import {
  inboxChannelRosterPageSchema,
  inboxChannelRosterRequestSchema,
  type InboxChannelRosterPage,
  type InboxChannelRosterRequest,
} from '@repo/contracts';

import type { ApiClient } from './client';
import { EXPECTED_MEMBER_HEADER } from './inboxConversations';
import { toApiError } from './errors';

/**
 * Reads one authorized page of this workspace's channel roster, for the inbox channel filter. The request is validated strictly
 * before it is sent (only a page size and an opaque cursor), the workspace comes only from the path, the cache is bypassed and a
 * non-success response throws an ApiError. The answer must name the workspace that was asked for, so a response meant for another
 * workspace is refused rather than shown.
 */
export async function listInboxChannelRoster(
  client: ApiClient,
  workspaceId: string,
  request: InboxChannelRosterRequest = {},
  { signal, expectedMemberId }: { signal?: AbortSignal; expectedMemberId?: string } = {}
): Promise<InboxChannelRosterPage> {
  const { limit, cursor } = inboxChannelRosterRequestSchema.parse(request);
  const response = await client.api.workspaces[':workspaceId'].inbox.channels.$get(
    { param: { workspaceId }, query: { limit: String(limit), ...(cursor ? { cursor } : {}) } },
    {
      ...(expectedMemberId ? { headers: { [EXPECTED_MEMBER_HEADER]: expectedMemberId } } : {}),
      init: { signal, cache: 'no-store' },
    }
  );
  if (!response.ok) {
    throw await toApiError(response);
  }
  const page = inboxChannelRosterPageSchema.parse(await response.json());
  if (page.workspaceId.toLowerCase() !== workspaceId.toLowerCase()) {
    throw new Error('Unexpected channel roster workspace.');
  }
  return page;
}
