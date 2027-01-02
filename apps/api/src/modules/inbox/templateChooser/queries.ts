import {
  WorkspaceStatus,
  isWorkspaceRole,
  roleHasPermission,
  type TemplateChooserResponse,
} from '@repo/contracts';
import {
  inboxChannels as channels,
  whatsappTemplates as templates,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';

import { APPROVED_TEMPLATE_STATUS, MAX_LANGUAGES, TEMPLATE_CHANNEL_TYPE } from './constants';
import {
  containsPattern,
  describeTemplate,
  encodeTemplateCursor,
  type TemplateCursorKey,
} from './utils';

/** The authenticated caller: the session user and the member row the route resolved for it. */
export type TemplateActor = { workspaceId: string; memberId: string; userId: string };

export type TemplateFilters = {
  name?: string;
  language?: string;
  q?: string;
  after?: TemplateCursorKey;
  limit: number;
};

// Re-check inside the read snapshot that the session user still is the active member of an active
// workspace and that the member's current role grants inbox.read. The route's earlier check can be stale.
async function authorizeTemplateReader(
  tx: Parameters<Parameters<Database['transaction']>[0]>[0],
  actor: TemplateActor
) {
  const [member] = await tx
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(
      and(
        eq(workspaceMembers.workspaceId, actor.workspaceId),
        eq(workspaceMembers.id, actor.memberId),
        eq(workspaceMembers.userId, actor.userId),
        isNull(workspaceMembers.removedAt),
        eq(workspaces.status, WorkspaceStatus.ACTIVE)
      )
    );
  if (!member) throw new Error('workspace_not_found');
  if (!isWorkspaceRole(member.role) || !roleHasPermission(member.role, 'inbox.read'))
    throw new Error('forbidden');
}

// List the approved templates of one WhatsApp channel in one workspace, from a single snapshot that
// first re-authorizes the caller. A channel that is missing, foreign or not WhatsApp reads as not found.
export function listApprovedTemplates(
  db: Database,
  actor: TemplateActor,
  channelId: string,
  filters: TemplateFilters
): Promise<TemplateChooserResponse> {
  const { workspaceId } = actor;
  return db.transaction(
    async (tx) => {
      await authorizeTemplateReader(tx, actor);
      return readApprovedTemplatePage(tx, workspaceId, channelId, filters);
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' }
  );
}

/** The original approved-template projection, shared by the legacy reader and the actor-bound preview. */
export async function readApprovedTemplatePage(
  tx: Parameters<Parameters<Database['transaction']>[0]>[0],
  workspaceId: string,
  channelId: string,
  filters: TemplateFilters
): Promise<TemplateChooserResponse> {
  const [channel] = await tx
    .select({ id: channels.id, type: channels.type, status: channels.status })
    .from(channels)
    .where(and(eq(channels.workspaceId, workspaceId), eq(channels.id, channelId)));
  if (!channel || channel.type !== TEMPLATE_CHANNEL_TYPE) throw new Error('channel_not_found');
  const scope = and(
    eq(templates.workspaceId, workspaceId),
    eq(templates.channelId, channelId),
    eq(templates.status, APPROVED_TEMPLATE_STATUS)
  );
  const search = filters.q ? containsPattern(filters.q) : undefined;
  const rows = await tx
    .select({
      id: templates.id,
      name: templates.name,
      language: templates.language,
      category: templates.category,
      components: templates.components,
      updatedAt: templates.updatedAt,
    })
    .from(templates)
    .where(
      and(
        scope,
        filters.name ? eq(templates.name, filters.name) : undefined,
        filters.language ? eq(templates.language, filters.language) : undefined,
        search
          ? sql`(${templates.name} ilike ${search} escape '\\' or exists (
              select 1 from jsonb_array_elements(
                case when jsonb_typeof(${templates.components}) = 'array'
                  then ${templates.components} else '[]'::jsonb end
              ) as part
              where jsonb_typeof(part -> 'text') = 'string'
                and (part ->> 'text') ilike ${search} escape '\\'
            ))`
          : undefined,
        filters.after
          ? sql`(${templates.name}, ${templates.language}) > (${filters.after.n}, ${filters.after.l})`
          : undefined
      )
    )
    .orderBy(asc(templates.name), asc(templates.language))
    .limit(filters.limit + 1);
  const page = rows.slice(0, filters.limit);
  const last = page.at(-1);
  const languages = await tx
    .selectDistinct({ language: templates.language })
    .from(templates)
    .where(scope)
    .orderBy(asc(templates.language))
    .limit(MAX_LANGUAGES);
  const [synced] = await tx
    .select({ at: sql<string | null>`max(${templates.lastSyncedAt})` })
    .from(templates)
    .where(and(eq(templates.workspaceId, workspaceId), eq(templates.channelId, channelId)));
  return {
    channel: { id: channel.id, type: TEMPLATE_CHANNEL_TYPE, status: channel.status },
    items: page.map(describeTemplate),
    cursor:
      rows.length > filters.limit && last
        ? encodeTemplateCursor({ n: last.name, l: last.language })
        : null,
    languages: languages.map((row) => row.language),
    lastSyncedAt: synced?.at ? new Date(synced.at).toISOString() : null,
  };
}
