import {
  canChangeMemberRole,
  isWorkspaceRole,
  roleHasPermission,
  WorkspaceRole,
  WorkspaceStatus,
} from '@repo/contracts';
import { sessions, users, workspaceMembers, workspaces, type Database } from '@repo/database';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';

import type { AuthSessionReader } from '../auth/types';
import { createWorkspacesDependencies } from '../workspaces/utils';
import { createSessionUserReader } from '../auth/utils';
import { changeMemberRole } from './changeMemberRole';
import { MemberAdminError } from './errors';
import { readMemberRoster } from './readMemberRoster';
import { createWorkspaceMemberRoutes } from './routes';
import type { StagedRoleOnly } from './types';

const sessionSchema = z.object({
  user: z.object({ id: z.uuid() }),
  session: z.object({ id: z.uuid(), userId: z.uuid(), token: z.string().min(1) }),
});

/** This staged router is not mounted by startup. It keeps the existing typed paths while
 * refusing every removal, self/owner change and unproven session. Default admission is closed. */
export function createStagedRoleOnlyRoutes({
  db,
  getSession,
  enabled = false,
}: {
  db: Database;
  getSession: AuthSessionReader;
  enabled?: boolean;
}) {
  const getSessionUser = createSessionUserReader(getSession, { requireVerifiedEmail: false });
  const { findMembership } = createWorkspacesDependencies(db, getSessionUser);
  const stage: StagedRoleOnly = {
    enabled: enabled === true,
    async capture(headers, expectedUserId) {
      const verified = sessionSchema.safeParse(
        await getSession({
          headers,
          query: { disableCookieCache: true, disableRefresh: true },
        })
      );
      if (
        !verified.success ||
        verified.data.user.id !== expectedUserId ||
        verified.data.session.userId !== expectedUserId
      )
        return null;
      const { id, token } = verified.data.session;
      const exactSession = and(
        eq(sessions.id, id),
        eq(sessions.userId, expectedUserId),
        gt(sessions.expiresAt, sql`statement_timestamp()`)
      );
      return {
        async verifyRoster({ workspaceId, memberId, role }) {
          const [row] = await db
            .select({
              token: sessions.token,
              memberId: workspaceMembers.id,
              role: workspaceMembers.role,
              workspaceId: workspaces.id,
            })
            .from(sessions)
            .innerJoin(users, eq(users.id, sessions.userId))
            .leftJoin(
              workspaceMembers,
              and(
                eq(workspaceMembers.userId, users.id),
                eq(workspaceMembers.workspaceId, workspaceId),
                eq(workspaceMembers.id, memberId),
                isNull(workspaceMembers.removedAt)
              )
            )
            .leftJoin(
              workspaces,
              and(
                eq(workspaces.id, workspaceMembers.workspaceId),
                eq(workspaces.status, WorkspaceStatus.ACTIVE)
              )
            )
            .where(exactSession);
          if (!row || row.token !== token) return 'no_session';
          if (row.memberId !== memberId || row.workspaceId !== workspaceId.toLowerCase())
            return 'no_member';
          return row.role === role &&
            isWorkspaceRole(row.role) &&
            roleHasPermission(row.role, 'members.view')
            ? 'active'
            : 'forbidden';
        },
        change(request, expectedRole) {
          if (
            !stage.enabled ||
            request.actorUserId !== expectedUserId ||
            request.actorMemberId === request.targetMemberId ||
            request.input.role === WorkspaceRole.OWNER
          )
            throw new MemberAdminError('forbidden');
          return changeMemberRole(db, request, async (tx, { actor, target, priorRequest }) => {
            // The existing transaction owns the workspace, actor and target locks. Pin the
            // exact signed session too; a revoked, swapped or expired credential cannot commit.
            const [session] = await tx
              .select({ token: sessions.token })
              .from(sessions)
              .where(exactSession)
              .for('share');
            if (!session || session.token !== token) throw new MemberAdminError('unauthenticated');
            const [unexpired] = await tx
              .select({ id: sessions.id })
              .from(sessions)
              .where(and(eq(sessions.id, id), gt(sessions.expiresAt, sql`clock_timestamp()`)));
            if (!unexpired) throw new MemberAdminError('unauthenticated');
            if (
              actor.role !== expectedRole ||
              target.id !== request.targetMemberId ||
              target.removedAt !== null ||
              target.role === WorkspaceRole.OWNER ||
              !canChangeMemberRole(actor.role, target.role, request.input.role)
            )
              throw new MemberAdminError('forbidden');
            if (priorRequest) {
              const { fromRole, toRole, resultVersion } = priorRequest.metadata;
              // A retry can confirm only the still-current original outcome and authority;
              // do not report an older role after another administrator has changed it.
              if (
                !isWorkspaceRole(fromRole) ||
                !isWorkspaceRole(toRole) ||
                toRole !== request.input.role
              )
                throw new MemberAdminError('idempotency_conflict');
              if (
                fromRole === WorkspaceRole.OWNER ||
                !canChangeMemberRole(actor.role, fromRole, toRole)
              )
                throw new MemberAdminError('forbidden');
              if (target.role !== toRole || target.version !== resultVersion)
                throw new MemberAdminError('version_conflict');
            }
          });
        },
      };
    },
  };
  return createWorkspaceMemberRoutes({
    getSessionUser,
    findMembership,
    readMemberRoster: (request) => readMemberRoster(db, request),
    changeMemberRole: (request) => changeMemberRole(db, request),
    removeMember: async () => {
      throw new MemberAdminError('forbidden');
    },
    writesEnabled: false,
    stagedRoleOnly: stage,
  });
}
