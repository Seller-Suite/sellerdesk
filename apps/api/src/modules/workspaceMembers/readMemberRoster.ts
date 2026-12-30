import {
  WorkspaceRole,
  WorkspaceStatus,
  canChangeMemberRole,
  canManageMember,
  memberManagementResponseSchema,
  permissionsForRole,
  type ManagedMember,
  type MemberManagementResponse,
} from '@repo/contracts';
import { workspaceMembers, workspaces, type Database } from '@repo/database';
import { and, asc, eq, isNull } from 'drizzle-orm';

import { ORDER_READ_TRANSACTION } from '../orders/constants';
import { MEMBER_ROSTER_LIMIT, UUID_PATTERN } from './constants';
import { MemberAdminError } from './errors';
import type { MemberRosterRequest } from './types';
import { MEMBER_VERSION_SQL, toKnownRole } from './utils';

/**
 * Lists the workspace's active members with each member's version and what the acting member may do to
 * them right now. Everything runs on one repeatable-read snapshot: the authenticated user, the member and
 * an active workspace are verified together, the stored role must grant `members.view` and the request's
 * claimed permissions can only narrow that (assigning or removing others also needs `members.manage`), and
 * only then are the members read. Nothing is returned on a
 * mismatch, so a rebound or removed member sees no names. While the write gate is off the answer says so
 * and carries no affordance. The flags are a convenience; every change is authorised again by the write.
 */
export async function readMemberRoster(
  db: Database,
  { workspaceId, actorMemberId, actorUserId, permissions, writesEnabled }: MemberRosterRequest
): Promise<MemberManagementResponse> {
  if (
    ![workspaceId, actorMemberId, actorUserId].every((id) => UUID_PATTERN.test(id)) ||
    !permissions.includes('members.view')
  ) {
    throw new MemberAdminError('forbidden');
  }

  return db.transaction(async (tx) => {
    const [actorRow] = await tx
      .select({ role: workspaceMembers.role })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.id, actorMemberId),
          eq(workspaceMembers.userId, actorUserId),
          isNull(workspaceMembers.removedAt),
          eq(workspaces.status, WorkspaceStatus.ACTIVE)
        )
      );
    if (!actorRow) {
      throw new MemberAdminError('not_a_member');
    }
    const actorRole = toKnownRole(actorRow.role);
    // The request's claim can only narrow what the stored role grants, never widen it.
    const granted = permissionsForRole(actorRole).filter((permission) =>
      permissions.includes(permission)
    );
    if (!granted.includes('members.view')) {
      throw new MemberAdminError('forbidden');
    }
    const mayManage = granted.includes('members.manage');

    const rows = await tx
      .select({
        id: workspaceMembers.id,
        displayName: workspaceMembers.displayName,
        role: workspaceMembers.role,
        joinedAt: workspaceMembers.joinedAt,
        version: MEMBER_VERSION_SQL,
      })
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), isNull(workspaceMembers.removedAt)))
      .orderBy(asc(workspaceMembers.joinedAt), asc(workspaceMembers.id))
      .limit(MEMBER_ROSTER_LIMIT);

    const members = rows.map((row) => ({ ...row, role: toKnownRole(row.role) }));
    if (!members.some((member) => member.id === actorMemberId)) {
      throw new MemberAdminError('not_a_member');
    }
    const activeOwnerCount = members.filter((member) => member.role === WorkspaceRole.OWNER).length;

    return memberManagementResponseSchema.parse({
      workspaceId,
      currentMemberId: actorMemberId,
      writesEnabled,
      members: members.map((member): ManagedMember => {
        const isCurrent = member.id === actorMemberId;
        // The last owner can be neither demoted nor removed, and nothing is offered while writes are off.
        const isProtectedLastOwner = member.role === WorkspaceRole.OWNER && activeOwnerCount <= 1;
        const offersChanges = writesEnabled && !isProtectedLastOwner;
        // Leaving needs no management right; assigning a role or removing someone else does.
        return {
          id: member.id,
          displayName: member.displayName,
          role: member.role,
          joinedAt: member.joinedAt.toISOString(),
          version: member.version,
          isCurrent,
          assignableRoles:
            offersChanges && mayManage
              ? Object.values(WorkspaceRole).filter(
                  (role) =>
                    role !== member.role && canChangeMemberRole(actorRole, member.role, role)
                )
              : [],
          canRemove:
            offersChanges && (isCurrent || (mayManage && canManageMember(actorRole, member.role))),
        };
      }),
    });
  }, ORDER_READ_TRANSACTION);
}
