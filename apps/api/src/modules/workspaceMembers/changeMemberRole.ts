import {
  AuditAction,
  WorkspaceRole,
  canChangeMemberRole,
  isWorkspaceRole,
  type ChangeMemberRoleResponse,
} from '@repo/contracts';
import { workspaceMembers, type Database } from '@repo/database';
import { and, eq, isNull, sql } from 'drizzle-orm';

import { MemberAdminError } from './errors';
import { lockMemberScope, writeMemberAudit, type MemberScope, type Tx } from './memberScope';
import type { ChangeMemberRoleRequest } from './types';
import { MEMBER_VERSION_SQL, hashMemberRequest } from './utils';

/**
 * Changes one member's role as the acting member, all inside one transaction. The actor's authority is
 * re-read from the database (never the request snapshot); the change needs the member's version to still
 * match (compare-and-swap, written into the UPDATE itself); the last active owner cannot be demoted; the
 * audit row is written in the same transaction; and a retried key returns the first outcome.
 */
export async function changeMemberRole(
  db: Database,
  request: ChangeMemberRoleRequest,
  authorizeStaged?: (tx: Tx, scope: MemberScope) => Promise<void>
): Promise<ChangeMemberRoleResponse> {
  const { workspaceId, targetMemberId, idempotencyKey, input } = request;
  const requestHash = hashMemberRequest(
    'change_role',
    workspaceId,
    request.actorMemberId,
    targetMemberId,
    [input.role, input.expectedVersion]
  );

  return db.transaction(async (tx) => {
    const scope = await lockMemberScope(tx, request);
    // A separate staged composition may narrow the existing transaction, including replay.
    if (authorizeStaged) await authorizeStaged(tx, scope);
    const { actor, target, activeOwnerCount, priorRequest } = scope;

    if (priorRequest) {
      const { metadata } = priorRequest;
      if (
        priorRequest.action !== AuditAction.MEMBER_ROLE_CHANGED ||
        metadata.requestHash !== requestHash ||
        !isWorkspaceRole(metadata.fromRole) ||
        !isWorkspaceRole(metadata.toRole) ||
        metadata.resultVersion === undefined
      ) {
        throw new MemberAdminError('idempotency_conflict');
      }
      return {
        member: { id: targetMemberId, role: metadata.toRole, version: metadata.resultVersion },
        previousRole: metadata.fromRole,
        replayed: true,
      };
    }

    if (!canChangeMemberRole(actor.role, target.role, input.role)) {
      throw new MemberAdminError('forbidden');
    }
    if (target.version !== input.expectedVersion) {
      throw new MemberAdminError('version_conflict');
    }
    if (target.role === input.role) {
      throw new MemberAdminError('role_unchanged');
    }
    if (target.role === WorkspaceRole.OWNER && activeOwnerCount <= 1) {
      throw new MemberAdminError('last_owner_protected');
    }

    // The version is part of the WHERE: a row that moved between the read and the write is not touched.
    const [updated] = await tx
      .update(workspaceMembers)
      .set({ role: input.role, updatedAt: sql`clock_timestamp()` })
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.id, targetMemberId),
          isNull(workspaceMembers.removedAt),
          sql`${MEMBER_VERSION_SQL} = ${input.expectedVersion}`
        )
      )
      .returning({ version: MEMBER_VERSION_SQL });
    if (!updated) {
      throw new MemberAdminError('version_conflict');
    }

    await writeMemberAudit(tx, request, AuditAction.MEMBER_ROLE_CHANGED, {
      idempotencyKey,
      requestHash,
      fromRole: target.role,
      toRole: input.role,
      resultVersion: updated.version,
    });
    return {
      member: { id: targetMemberId, role: input.role, version: updated.version },
      previousRole: target.role,
      replayed: false,
    };
  });
}
