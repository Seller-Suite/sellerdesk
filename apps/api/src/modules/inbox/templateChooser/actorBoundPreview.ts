import {
  isWorkspaceRole,
  permissionsForRole,
  WorkspaceStatus,
  type Permission,
  type TemplatePreviewResponse,
} from '@repo/contracts';
import {
  inboxConversations,
  sessions,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';

import { readApprovedTemplatePage, type TemplateFilters } from './queries';

export type TemplatePreviewActor = Readonly<{
  workspaceId: string;
  userId: string;
  sessionId: string;
  sessionToken: string;
  memberId: string;
  permissions: readonly Permission[];
}>;

export class TemplatePreviewRefused extends Error {
  constructor(readonly status: 401 | 403 | 404) {
    super('Template preview is unavailable.');
  }
}

/** Hold exact actor, session and conversation through the existing approved-template projection.
 * Repeatable read provides the same original snapshot; row locks make a concurrent retirement wait
 * or produce a safe serialization failure. No business writes or external auth calls in the transaction. */
export function readActorBoundTemplatePreview(
  db: Database,
  actor: TemplatePreviewActor,
  channelId: string,
  conversationId: string,
  filters: TemplateFilters
): Promise<TemplatePreviewResponse> {
  return db.transaction(
    async (tx) => {
      const [workspace] = await tx
        .select({ id: workspaces.id })
        .from(workspaces)
        .where(
          and(eq(workspaces.id, actor.workspaceId), eq(workspaces.status, WorkspaceStatus.ACTIVE))
        )
        .for('share');
      if (!workspace) throw new TemplatePreviewRefused(404);
      const [member] = await tx
        .select({ role: workspaceMembers.role })
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, actor.workspaceId),
            eq(workspaceMembers.id, actor.memberId),
            eq(workspaceMembers.userId, actor.userId),
            isNull(workspaceMembers.removedAt)
          )
        )
        .for('share');
      if (!member) throw new TemplatePreviewRefused(404);
      if (!isWorkspaceRole(member.role)) throw new TemplatePreviewRefused(403);
      const permissions = permissionsForRole(member.role);
      if (
        !permissions.includes('inbox.read') ||
        [...permissions].sort().join(',') !== [...actor.permissions].sort().join(',')
      )
        throw new TemplatePreviewRefused(403);
      const sessionWhere = and(
        eq(sessions.id, actor.sessionId),
        eq(sessions.userId, actor.userId),
        eq(sessions.token, actor.sessionToken),
        gt(sessions.expiresAt, sql`clock_timestamp()`)
      );
      const [session] = await tx
        .select({ id: sessions.id })
        .from(sessions)
        .where(sessionWhere)
        .for('share');
      if (!session) throw new TemplatePreviewRefused(401);
      const [conversation] = await tx
        .select({ id: inboxConversations.id })
        .from(inboxConversations)
        .where(
          and(
            eq(inboxConversations.workspaceId, actor.workspaceId),
            eq(inboxConversations.id, conversationId),
            eq(inboxConversations.channelId, channelId)
          )
        )
        .for('share');
      if (!conversation) throw new TemplatePreviewRefused(404);
      const page = await readApprovedTemplatePage(tx, actor.workspaceId, channelId, filters);
      const [stillLive] = await tx.select({ id: sessions.id }).from(sessions).where(sessionWhere);
      if (!stillLive) throw new TemplatePreviewRefused(401);
      return {
        ...page,
        workspaceId: actor.workspaceId,
        userId: actor.userId,
        sessionId: actor.sessionId,
        memberId: actor.memberId,
        conversationId,
        permissions,
      };
    },
    { isolationLevel: 'repeatable read' }
  );
}
