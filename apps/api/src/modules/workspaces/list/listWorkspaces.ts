import {
  isWorkspaceRole,
  permissionsForRole,
  WorkspaceStatus,
  type WorkspaceListItem,
} from '@repo/contracts';
import { users, workspaceMembers, workspaces, type Database } from '@repo/database';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';

import { WORKSPACE_LIST_SNAPSHOT } from './constants';

const sessionUserIdSchema = z.uuid();

/** Raised when the account the session names no longer exists in the snapshot the list is read from. */
export class WorkspaceListActorGoneError extends Error {
  constructor() {
    super('The signed-in account is no longer available.');
    this.name = 'WorkspaceListActorGoneError';
  }
}

/** Narrows a stored role to a known role, failing loudly if the database holds anything else. */
function toListedRole(role: string) {
  if (!isWorkspaceRole(role)) {
    throw new Error('A workspace membership holds an unknown role.');
  }
  return role;
}

/**
 * Lists the active workspaces the session user actively belongs to, oldest membership first. The account is re-read first,
 * in the same read-only repeatable-read snapshot as the memberships, so an account that is gone returns no workspaces and
 * raises WorkspaceListActorGoneError instead of an empty list. The role and its permissions come from the member row of that
 * snapshot; nothing the client sent is trusted. Only id, name, timezone, role and permissions are selected.
 */
export async function listWorkspacesForUser(
  db: Database,
  userId: string
): Promise<WorkspaceListItem[]> {
  if (!sessionUserIdSchema.safeParse(userId).success) throw new WorkspaceListActorGoneError();

  return db.transaction(async (tx) => {
    const [actor] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId));
    if (!actor) throw new WorkspaceListActorGoneError();

    const rows = await tx
      .select({
        id: workspaces.id,
        name: workspaces.name,
        timezone: workspaces.timezone,
        role: workspaceMembers.role,
      })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(
        and(
          eq(workspaceMembers.userId, actor.id),
          isNull(workspaceMembers.removedAt),
          eq(workspaces.status, WorkspaceStatus.ACTIVE)
        )
      )
      .orderBy(asc(workspaceMembers.joinedAt), asc(workspaces.id));

    return rows.map((row): WorkspaceListItem => {
      const role = toListedRole(row.role);
      return { ...row, role, permissions: permissionsForRole(role) };
    });
  }, WORKSPACE_LIST_SNAPSHOT);
}
