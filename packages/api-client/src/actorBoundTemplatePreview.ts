import type { ActorBoundTemplatePreviewAppType } from '@repo/api';
import {
  templatePreviewRequestSchema,
  templatePreviewResponseSchema,
  TEMPLATE_CHOOSER_DEFAULT_LIMIT,
  type Permission,
  type TemplatePreviewResponse,
} from '@repo/contracts';
import type { hc } from 'hono/client';

import { registerRequestDispatchGuard } from './authenticatedFetch';
import { ApiError, toApiError } from './errors';
import type { TemplateChooserFilters } from './templateChooser';

/** Supplied only by the future actual composed app client; no default or legacy transport. */
export type ActorBoundTemplatePreviewClient = ReturnType<
  typeof hc<ActorBoundTemplatePreviewAppType>
>;
export type TemplatePreviewReadAttempt = Readonly<{
  client: ActorBoundTemplatePreviewClient;
  workspaceId: string;
  userId: string;
  memberId: string;
  sessionId: string;
  conversationId: string;
  channelId: string;
  permissions: readonly Permission[];
  isCurrent: () => boolean;
}>;

export class TemplatePreviewRetired extends Error {
  constructor() {
    super('Template preview opening retired.');
    this.name = 'TemplatePreviewRetired';
  }
}

/** Body-only preview, exact authority before credentials, dispatch and every decode boundary. */
export async function listActorBoundTemplatePreview(
  attempt: TemplatePreviewReadAttempt,
  filters: TemplateChooserFilters = {},
  signal?: AbortSignal
): Promise<TemplatePreviewResponse> {
  const { client, workspaceId, userId, memberId, sessionId, conversationId, channelId, isCurrent } =
    attempt;
  const permissions = [...attempt.permissions].sort();
  const fingerprint = permissions.join(',');
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  const live = () =>
    !controller.signal.aborted &&
    attempt.client === client &&
    attempt.workspaceId === workspaceId &&
    attempt.userId === userId &&
    attempt.memberId === memberId &&
    attempt.sessionId === sessionId &&
    attempt.conversationId === conversationId &&
    attempt.channelId === channelId &&
    attempt.isCurrent === isCurrent &&
    [...attempt.permissions].sort().join(',') === fingerprint &&
    permissions.includes('inbox.read') &&
    isCurrent();
  const assertCurrent = () => {
    if (!live()) throw new TemplatePreviewRetired();
  };
  const release = registerRequestDispatchGuard(controller.signal, live);
  try {
    assertCurrent();
    const input = {
      expectedUserId: userId,
      expectedSessionId: sessionId,
      expectedMemberId: memberId,
      expectedConversationId: conversationId,
      expectedPermissions: permissions,
      name: filters.name || undefined,
      language: filters.language || undefined,
      q: filters.q?.trim() || undefined,
      limit: String(filters.limit ?? TEMPLATE_CHOOSER_DEFAULT_LIMIT),
      cursor: filters.cursor,
    };
    templatePreviewRequestSchema.parse(input);
    const response = await client.api.workspaces[':workspaceId'].inbox.channels[
      ':channelId'
    ].templates.preview.$post(
      { param: { workspaceId, channelId }, json: input },
      { init: { signal: controller.signal, cache: 'no-store' } }
    );
    function retired(): never {
      if ([401, 403, 404].includes(response.status))
        throw new ApiError(response.status, 'unknown_error', 'Request failed');
      throw new TemplatePreviewRetired();
    }
    if (!live()) retired();
    if (!response.ok) {
      const error = await toApiError(response);
      if (!live()) retired();
      throw error;
    }
    if (response.status !== 200) throw new Error('Template preview response mismatch.');
    let raw: unknown;
    try {
      raw = await response.json();
    } catch (error) {
      if (!live()) retired();
      throw error;
    }
    assertCurrent();
    const page = templatePreviewResponseSchema.parse(raw);
    assertCurrent();
    if (
      page.workspaceId !== workspaceId ||
      page.userId !== userId ||
      page.memberId !== memberId ||
      page.sessionId !== sessionId ||
      page.conversationId !== conversationId ||
      page.channel.id !== channelId ||
      [...page.permissions].sort().join(',') !== fingerprint ||
      page.items.length > Number(input.limit) ||
      new Set(page.items.map(({ id }) => id)).size !== page.items.length ||
      (page.cursor === filters.cursor && page.cursor !== null)
    )
      throw new Error('Template preview response mismatch.');
    return page;
  } finally {
    release();
    signal?.removeEventListener('abort', abort);
  }
}
