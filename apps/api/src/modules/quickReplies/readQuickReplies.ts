import {
  isWorkspaceRole,
  permissionsForRole,
  roleHasPermission,
  WorkspaceStatus,
  type Permission,
  type QuickReplyReadRequest,
  type QuickReplyReadResponse,
} from '@repo/contracts';
import {
  quickReplies,
  workspaceMembers,
  workspaces,
  sessions,
  type Database,
} from '@repo/database';
import { and, asc, eq, gt, isNull, or, sql } from 'drizzle-orm';

export type QuickReplyReadActor = {
  workspaceId: string;
  memberId: string;
  userId: string;
  sessionId: string;
  sessionToken: string;
  permissions: Permission[];
};
export class QuickReplyReadRefused extends Error {
  constructor(readonly status: 401 | 403 | 404) {
    super('Quick replies are unavailable.');
  }
}

/** Escape every PostgreSQL LIKE metacharacter in seller-entered private text. */
function containsPattern(text: string): string {
  return '%' + text.replace(/[!%_]/g, '!$&') + '%';
}

/**
 * Reuse the existing saved-reply table and shortcut pagination. Hold the active workspace
 * original member and independently verified session row while reading. No external database
 * request is made while holding these locks, so the shared auth pool cannot deadlock. No writes.
 */
export async function readQuickReplies(
  db: Database,
  actor: QuickReplyReadActor,
  query: Pick<QuickReplyReadRequest, 'search' | 'cursor'> & { limit: number }
): Promise<QuickReplyReadResponse> {
  if (!actor.permissions.includes('inbox.read')) throw new QuickReplyReadRefused(403);
  return db.transaction(async (tx) => {
    const [workspace] = await tx
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(
        and(eq(workspaces.id, actor.workspaceId), eq(workspaces.status, WorkspaceStatus.ACTIVE))
      )
      .for('share');
    if (!workspace) throw new QuickReplyReadRefused(404);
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
    if (!member) throw new QuickReplyReadRefused(404);
    if (!isWorkspaceRole(member.role)) throw new QuickReplyReadRefused(403);
    const permissions = permissionsForRole(member.role);
    if (
      !roleHasPermission(member.role, 'inbox.read') ||
      [...permissions].sort().join(',') !== [...actor.permissions].sort().join(',')
    )
      throw new QuickReplyReadRefused(403);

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
    if (!session) throw new QuickReplyReadRefused(401);

    const pattern = query.search ? containsPattern(query.search) : undefined;
    const rows = await tx
      .select()
      .from(quickReplies)
      .where(
        and(
          eq(quickReplies.workspaceId, actor.workspaceId),
          query.cursor ? gt(quickReplies.shortcut, query.cursor) : undefined,
          pattern
            ? or(
                sql`${quickReplies.shortcut} ilike ${pattern} escape '!'`,
                sql`${quickReplies.body} ilike ${pattern} escape '!'`
              )
            : undefined
        )
      )
      .orderBy(asc(quickReplies.shortcut))
      .limit(query.limit + 1);
    // All actor rows remain locked; recheck expiry after the read inside the same transaction.
    const [stillLive] = await tx.select({ id: sessions.id }).from(sessions).where(sessionWhere);
    if (!stillLive) throw new QuickReplyReadRefused(401);
    const items = rows.slice(0, query.limit).map((row) => ({
      id: row.id,
      shortcut: row.shortcut,
      body: row.body,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));
    return {
      workspaceId: actor.workspaceId,
      memberId: actor.memberId,
      userId: actor.userId,
      sessionId: actor.sessionId,
      permissions,
      items,
      nextCursor: rows.length > query.limit ? items[items.length - 1]!.shortcut : null,
    };
  });
}
