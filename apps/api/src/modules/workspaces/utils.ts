import {
  AuditAction,
  isWorkspaceRole,
  permissionsForRole,
  WORKSPACE_NAME_MAX_LENGTH,
  WorkspaceRole,
  WorkspaceStatus,
  type WorkspaceListItem,
} from '@repo/contracts';
import { auditEvents, users, workspaceMembers, workspaces, type Database } from '@repo/database';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';

import { getWorkspaceLimit } from '../entitlements/utils';
import { DEFAULT_OWNER_DISPLAY_NAME, MEMBERS_LIST_LIMIT } from './constants';
import type { WorkspacesDependencies } from './types';

/** Narrows a stored role string to a known role, failing loudly if the database holds anything else. */
function toWorkspaceRole(role: string) {
  if (!isWorkspaceRole(role)) {
    throw new Error('A workspace membership holds an unknown role.');
  }
  return role;
}

/** Connects the workspace routes to the database; the creation limit comes from the signup plan. */
export function createWorkspacesDependencies(
  db: Database,
  getSessionUser: WorkspacesDependencies['getSessionUser'],
  workspaceLimit: number | null = getWorkspaceLimit()
): WorkspacesDependencies {
  return {
    getSessionUser,

    /** Finds the user's active membership in an active workspace. */
    async findMembership(workspaceId, userId) {
      const [row] = await db
        .select({ memberId: workspaceMembers.id, role: workspaceMembers.role })
        .from(workspaceMembers)
        .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.userId, userId),
            isNull(workspaceMembers.removedAt),
            eq(workspaces.status, WorkspaceStatus.ACTIVE)
          )
        );
      return row ? { memberId: row.memberId, role: toWorkspaceRole(row.role) } : null;
    },

    /** Lists the workspaces the user actively belongs to, oldest membership first. */
    async listWorkspaces(userId) {
      const rows = await db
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
            eq(workspaceMembers.userId, userId),
            isNull(workspaceMembers.removedAt),
            eq(workspaces.status, WorkspaceStatus.ACTIVE)
          )
        )
        .orderBy(asc(workspaceMembers.joinedAt), asc(workspaces.id));

      return rows.map((row): WorkspaceListItem => {
        const role = toWorkspaceRole(row.role);
        return { ...row, role, permissions: permissionsForRole(role) };
      });
    },

    /** Creates a workspace, makes the caller its owner and audits it, all in one transaction. */
    async createWorkspace({ user, name, timezone, category, ...details }) {
      return db.transaction(async (tx) => {
        // Lock the caller's user row so two parallel creates are counted one after the other.
        await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.id, user.id))
          .for('no key update');

        if (workspaceLimit !== null) {
          const [owned] = await tx
            .select({ count: sql<number>`count(*)::int` })
            .from(workspaceMembers)
            .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
            .where(
              and(
                eq(workspaceMembers.userId, user.id),
                eq(workspaceMembers.role, WorkspaceRole.OWNER),
                isNull(workspaceMembers.removedAt),
                eq(workspaces.status, WorkspaceStatus.ACTIVE)
              )
            );
          if ((owned?.count ?? 0) >= workspaceLimit) {
            return { status: 'limit_reached' as const };
          }
        }

        const [workspace] = await tx
          .insert(workspaces)
          .values({
            name,
            ...(timezone && { timezone }),
            businessCategory: category,
            country: details.country,
            currency: details.currency,
            description: details.description,
            websiteUrl: details.websiteUrl,
            taxId: details.taxId,
            companyEmail: details.companyEmail,
          })
          .returning({ id: workspaces.id, name: workspaces.name, timezone: workspaces.timezone });
        if (!workspace) throw new Error('Workspace insert returned no row.');

        const displayName =
          user.name.trim().slice(0, WORKSPACE_NAME_MAX_LENGTH) || DEFAULT_OWNER_DISPLAY_NAME;
        const [member] = await tx
          .insert(workspaceMembers)
          .values({
            workspaceId: workspace.id,
            userId: user.id,
            role: WorkspaceRole.OWNER,
            displayName,
          })
          .returning({ id: workspaceMembers.id });
        if (!member) throw new Error('Workspace member insert returned no row.');

        await tx.insert(auditEvents).values({
          workspaceId: workspace.id,
          actorUserId: user.id,
          actorMemberId: member.id,
          action: AuditAction.WORKSPACE_CREATED,
          targetType: 'workspace',
          targetId: workspace.id,
        });

        return {
          status: 'created' as const,
          workspace: {
            ...workspace,
            role: WorkspaceRole.OWNER,
            permissions: permissionsForRole(WorkspaceRole.OWNER),
          },
        };
      });
    },

    /** Lists the workspace's active members, oldest first; only ids, names and roles leave the server. */
    async listMembers(workspaceId) {
      const rows = await db
        .select({
          id: workspaceMembers.id,
          displayName: workspaceMembers.displayName,
          role: workspaceMembers.role,
          joinedAt: workspaceMembers.joinedAt,
        })
        .from(workspaceMembers)
        .where(
          and(eq(workspaceMembers.workspaceId, workspaceId), isNull(workspaceMembers.removedAt))
        )
        .orderBy(asc(workspaceMembers.joinedAt), asc(workspaceMembers.id))
        .limit(MEMBERS_LIST_LIMIT);

      return rows.map((row) => ({
        ...row,
        role: toWorkspaceRole(row.role),
        joinedAt: row.joinedAt.toISOString(),
      }));
    },
  };
}
