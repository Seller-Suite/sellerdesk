import {
  AuditAction,
  WorkspaceRole,
  canManageMember,
  type RemoveMemberResponse,
} from '@repo/contracts';
import { workspaceMembers, type Database } from '@repo/database';
import { and, eq, isNull, sql } from 'drizzle-orm';

import { MemberAdminError } from './errors';
import { lockMemberScope, writeMemberAudit } from './memberScope';
import type { RemoveMemberRequest } from './types';
import { MEMBER_VERSION_SQL, hashMemberRequest } from './utils';

/**
 * Removes a member, or lets a member leave when the target is the actor, inside one transaction. Removing
 * someone else needs the live authority to manage that member's current role; leaving needs only active
 * membership. Both are compare-and-swap on the member's version, refuse to take away the last active owner,
 * write the audit row in the same transaction, and answer a retried key with the first outcome. The row is
 * soft-removed so history that references the member stays intact.
 */
export async function removeMember(
  db: Database,
  request: RemoveMemberRequest
): Promise<RemoveMemberResponse> {
  const { workspaceId, targetMemberId, idempotencyKey, input } = request;
  const requestHash = hashMemberRequest(
    'remove',
    workspaceId,
    request.actorMemberId,
    targetMemberId,
    [input.expectedVersion]
  );

  return db.transaction(async (tx) => {
    const { actor, target, activeOwnerCount, priorRequest } = await lockMemberScope(tx, request);

    if (priorRequest) {
      const { action, metadata } = priorRequest;
      const isRemoval = action === AuditAction.MEMBER_REMOVED || action === AuditAction.MEMBER_LEFT;
      if (!isRemoval || metadata.requestHash !== requestHash) {
        throw new MemberAdminError('idempotency_conflict');
      }
      return {
        memberId: targetMemberId,
        outcome: action === AuditAction.MEMBER_LEFT ? 'left' : 'removed',
        replayed: true,
      };
    }

    const isLeaving = target.id === actor.id;
    if (!isLeaving && !canManageMember(actor.role, target.role)) {
      throw new MemberAdminError('forbidden');
    }
    if (target.version !== input.expectedVersion) {
      throw new MemberAdminError('version_conflict');
    }
    if (target.role === WorkspaceRole.OWNER && activeOwnerCount <= 1) {
      throw new MemberAdminError('last_owner_protected');
    }

    const [updated] = await tx
      .update(workspaceMembers)
      .set({ removedAt: sql`clock_timestamp()`, updatedAt: sql`clock_timestamp()` })
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.id, targetMemberId),
          isNull(workspaceMembers.removedAt),
          sql`${MEMBER_VERSION_SQL} = ${input.expectedVersion}`
        )
      )
      .returning({ id: workspaceMembers.id });
    if (!updated) {
      throw new MemberAdminError('version_conflict');
    }

    await writeMemberAudit(
      tx,
      request,
      isLeaving ? AuditAction.MEMBER_LEFT : AuditAction.MEMBER_REMOVED,
      { idempotencyKey, requestHash, fromRole: target.role }
    );
    return { memberId: targetMemberId, outcome: isLeaving ? 'left' : 'removed', replayed: false };
  });
}
