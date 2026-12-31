import { toApiError, type ApiClient } from '@repo/api-client';
import {
  cursorSchema,
  inboxConversationDetailSchema,
  inboxConversationSearchRequestSchema,
  inboxConversationsPageSchema,
  timelineItemSchema,
  type InboxConversationDetail,
  type InboxConversationSearchRequest,
  type InboxConversationsPage,
} from '@repo/contracts';

import type { MarkReadInput, RequestOptions, TimelinePage } from './types';

const NO_STORE: RequestInit = { cache: 'no-store' };

/** Reads an opaque keyset cursor from a response body; anything but null or a valid token is rejected. */
function parseCursor(body: unknown) {
  const cursor = body && typeof body === 'object' && 'cursor' in body ? body.cursor : undefined;
  return cursorSchema.nullable().parse(cursor ?? null);
}

/**
 * Searches this workspace's conversations with the term in a JSON body, never in a URL. The request is validated strictly before it
 * is sent, the workspace comes only from the path, the cache is bypassed, and a non-success answer throws an ApiError. There is no
 * GET fallback: a search that cannot be posted fails.
 */
export async function searchInboxConversations(
  client: ApiClient,
  workspaceId: string,
  request: InboxConversationSearchRequest,
  { signal }: RequestOptions = {}
): Promise<InboxConversationsPage> {
  const json = inboxConversationSearchRequestSchema.parse(request);
  const response = await client.api.workspaces[':workspaceId'].inbox.search.$post(
    { param: { workspaceId }, json },
    { init: { ...NO_STORE, signal } }
  );
  if (!response.ok) throw await toApiError(response);
  return inboxConversationsPageSchema.parse(await response.json());
}

/** Reads one conversation's detail; a conversation outside the workspace is the same 404 as a missing one. */
export async function getInboxConversation(
  client: ApiClient,
  workspaceId: string,
  conversationId: string,
  { signal }: RequestOptions = {}
): Promise<InboxConversationDetail> {
  const response = await client.api.workspaces[':workspaceId'].inbox.conversations[
    ':conversationId'
  ].$get({ param: { workspaceId, conversationId } }, { init: { ...NO_STORE, signal } });
  if (!response.ok) throw await toApiError(response);
  return inboxConversationDetailSchema.parse(await response.json());
}

/** Reads one newest-first page of a conversation's timeline using the server's opaque cursor. */
export async function listInboxTimeline(
  client: ApiClient,
  workspaceId: string,
  conversationId: string,
  { cursor, limit }: { cursor?: string; limit: number },
  { signal }: RequestOptions = {}
): Promise<TimelinePage> {
  const response = await client.api.workspaces[':workspaceId'].inbox.conversations[
    ':conversationId'
  ].timeline.$get(
    { param: { workspaceId, conversationId }, query: { limit: String(limit), cursor } },
    { init: { ...NO_STORE, signal } }
  );
  if (!response.ok) throw await toApiError(response);
  const body: unknown = await response.json();
  const items = body && typeof body === 'object' && 'items' in body ? body.items : undefined;
  return {
    items: timelineItemSchema.array().parse(items),
    cursor: parseCursor(body),
  };
}

/** Records that the seller opened the conversation through a message; the server keeps the mark monotonic. */
export async function markInboxConversationRead(
  client: ApiClient,
  workspaceId: string,
  conversationId: string,
  { throughMessageId }: MarkReadInput
): Promise<void> {
  const response = await client.api.workspaces[':workspaceId'].inbox.conversations[
    ':conversationId'
  ].read.$post({
    param: { workspaceId, conversationId },
    json: { source: 'open', throughMessageId },
  });
  if (!response.ok) throw await toApiError(response);
}
