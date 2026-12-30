import {
  templateChooserQuerySchema,
  templateChooserResponseSchema,
  type TemplateChooserResponse,
} from '@repo/contracts';

import type { ApiClient } from './client';
import { toApiError } from './errors';

/** Filters for the template chooser; an empty search or language is the same as none. */
export type TemplateChooserFilters = {
  name?: string;
  language?: string;
  q?: string;
  limit?: number;
  cursor?: string;
};

/**
 * Lists the APPROVED templates of one WhatsApp channel, scoped to the workspace and channel in the path.
 * The response must describe the channel that was asked for, so a mixed-up reply is never shown as that channel's list.
 */
export async function listApprovedTemplates(
  client: ApiClient,
  workspaceId: string,
  channelId: string,
  filters: TemplateChooserFilters = {},
  { signal }: { signal?: AbortSignal } = {}
): Promise<TemplateChooserResponse> {
  const query = templateChooserQuerySchema.parse({
    name: filters.name || undefined,
    language: filters.language || undefined,
    q: filters.q?.trim() || undefined,
    limit: filters.limit === undefined ? undefined : String(filters.limit),
    cursor: filters.cursor,
  });
  const response = await client.api.workspaces[':workspaceId'].inbox.channels[
    ':channelId'
  ].templates.$get(
    {
      param: { workspaceId, channelId },
      query: {
        ...(query.name !== undefined && { name: query.name }),
        ...(query.language !== undefined && { language: query.language }),
        ...(query.q !== undefined && { q: query.q }),
        ...(query.limit !== undefined && { limit: String(query.limit) }),
        ...(query.cursor !== undefined && { cursor: query.cursor }),
      },
    },
    { init: { signal, cache: 'no-store' } }
  );
  if (!response.ok) throw await toApiError(response);
  const parsed = templateChooserResponseSchema.parse(await response.json());
  if (parsed.channel.id !== channelId) throw new Error('The template list is for another channel.');
  return parsed;
}
