import {
  AuditAction,
  getBillingCurrency,
  isWorkspaceRole,
  permissionsForRole,
  WORKSPACE_NAME_MAX_LENGTH,
  WorkspaceRole,
  WorkspaceStatus,
  type WorkspaceListItem,
} from '@repo/contracts';
import {
  auditEvents,
  workspaceCreationRequests,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';

import { ensureBillingAccount, getWorkspaceLimit, lockBillingAccount } from '../entitlements/utils';
import { DEFAULT_OWNER_DISPLAY_NAME, MEMBERS_LIST_LIMIT } from './constants';
import { createWriteCapabilitySnapshotReader } from './readWriteCapabilitySnapshot';
import type { WorkspacesDependencies } from './types';

/** Narrows a stored role string to a known role, failing loudly if the database holds anything else. */
function toWorkspaceRole(role: string) {
  if (!isWorkspaceRole(role)) {
    throw new Error('A workspace membership holds an unknown role.');
  }
  return role;
}

/** Connects the workspace routes to the database; creation resolves the plan limit under the billing account lock. */
export function createWorkspacesDependencies(
  db: Database,
  getSessionUser: WorkspacesDependencies['getSessionUser']
): WorkspacesDependencies {
  return {
    getSessionUser,

    /** Finds the user's active membership in an active workspace. */
    async findMembership(workspaceId, userId) {
      const [row] = await db
        .select({
          memberId: workspaceMembers.id,
          role: workspaceMembers.role,
          currency: workspaces.currency,
        })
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
      return row
        ? { memberId: row.memberId, role: toWorkspaceRole(row.role), currency: row.currency }
        : null;
    },

    readWriteCapabilitySnapshot: createWriteCapabilitySnapshotReader(db),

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

    /** Creates a workspace and makes the caller its owner in one transaction; a full account returns its limit and count, a repeated key returns the first workspace, and the audit write is best-effort. */
    async createWorkspace({ user, name, timezone, category, idempotencyKey, ...details }) {
      return db.transaction(async (tx) => {
        // Lock the caller's billing account so two parallel creates are counted one after the other.
        const billingAccountId = await ensureBillingAccount(
          tx,
          user.id,
          getBillingCurrency({ country: details.country, currency: details.currency })
        );
        const { status: accountStatus } = await lockBillingAccount(tx, billingAccountId);

        // A retried request returns its first workspace before the limit is checked, so it uses no extra slot.
        if (idempotencyKey) {
          const [existing] = await tx
            .select({ id: workspaces.id, name: workspaces.name, timezone: workspaces.timezone })
            .from(workspaceCreationRequests)
            .innerJoin(workspaces, eq(workspaces.id, workspaceCreationRequests.workspaceId))
            .where(
              and(
                eq(workspaceCreationRequests.userId, user.id),
                eq(workspaceCreationRequests.idempotencyKey, idempotencyKey)
              )
            );
          if (existing) {
            return {
              status: 'created' as const,
              replayed: true,
              workspace: {
                ...existing,
                role: WorkspaceRole.OWNER,
                permissions: permissionsForRole(WorkspaceRole.OWNER),
              },
            };
          }
        }

        const workspaceLimit = await getWorkspaceLimit(tx, billingAccountId, accountStatus);
        if (workspaceLimit !== null) {
          // Counts every active workspace billed to the account, including ones the caller is not a member of.
          const [held] = await tx
            .select({ count: sql<number>`count(*)::int` })
            .from(workspaces)
            .where(
              and(
                eq(workspaces.billingAccountId, billingAccountId),
                eq(workspaces.status, WorkspaceStatus.ACTIVE)
              )
            );
          const current = held?.count ?? 0;
          if (current >= workspaceLimit) {
            return {
              status: 'limit_reached' as const,
              limitKey: 'workspaces.max' as const,
              limit: workspaceLimit,
              current,
            };
          }
        }

        const [workspace] = await tx
          .insert(workspaces)
          .values({
            billingAccountId,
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

        if (idempotencyKey) {
          await tx
            .insert(workspaceCreationRequests)
            .values({ userId: user.id, idempotencyKey, workspaceId: workspace.id });
        }

        // The audit write runs in a savepoint so a failure cannot roll back the workspace.
        try {
          await tx.transaction(async (auditTx) => {
            await auditTx.insert(auditEvents).values({
              workspaceId: workspace.id,
              actorUserId: user.id,
              actorMemberId: member.id,
              action: AuditAction.WORKSPACE_CREATED,
              targetType: 'workspace',
              targetId: workspace.id,
            });
          });
        } catch {
          console.error('Could not write the workspace.created audit event.');
        }

        return {
          status: 'created' as const,
          replayed: false,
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
