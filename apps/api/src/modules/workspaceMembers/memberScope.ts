import { AuditAction, WorkspaceRole, WorkspaceStatus } from '@repo/contracts';
import { auditEvents, workspaceMembers, workspaces, type Database } from '@repo/database';
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';

import {
  MEMBER_ADMIN_AUDIT_ACTIONS,
  MEMBER_ADMIN_KEY_LOCK_PREFIX,
  MEMBER_AUDIT_TARGET_TYPE,
} from './constants';
import { MemberAdminError } from './errors';
import type { MemberAdminActor } from './types';
import {
  MEMBER_VERSION_SQL,
  memberAuditMetadataSchema,
  toKnownRole,
  type MemberAuditMetadata,
} from './utils';

export type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/** One locked member row, with its role already checked to be a known role. */
export type LockedMember = {
  id: string;
  userId: string | null;
  displayName: string;
  role: WorkspaceRole;
  joinedAt: Date;
  removedAt: Date | null;
  version: string;
};

/** The state a request works on once the scope is locked: the live actor, the live target and the owner head-count. */
export type MemberScope = {
  actor: LockedMember;
  target: LockedMember;
  activeOwnerCount: number;
  /** The recorded outcome of an earlier request with the same key, when this is a retry. */
  priorRequest: { action: AuditAction; metadata: MemberAuditMetadata } | null;
};

/**
 * Takes every lock a membership change needs, in one fixed order, and re-reads the acting member from the
 * database inside the transaction (the request's own role snapshot is never trusted). Order: retry-key
 * advisory lock, the workspace row (no key update, so ordinary inserts that reference it are not blocked
 * but two administrators of one workspace queue), then the actor, target and every active owner row in id
 * order. A concurrent role change or removal waits here, so owner counts and the target's state cannot shift
 * between the check and the write.
 */
export async function lockMemberScope(
  tx: Tx,
  request: MemberAdminActor & { targetMemberId: string }
): Promise<MemberScope> {
  const { workspaceId, actorMemberId, actorUserId, targetMemberId, idempotencyKey } = request;
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`${MEMBER_ADMIN_KEY_LOCK_PREFIX}:${workspaceId}:${actorMemberId}:${idempotencyKey}`}, 0))`
  );

  const [workspace] = await tx
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(and(eq(workspaces.id, workspaceId), eq(workspaces.status, WorkspaceStatus.ACTIVE)))
    .for('no key update');
  if (!workspace) {
    throw new MemberAdminError('workspace_unavailable');
  }

  const rows = await tx
    .select({
      id: workspaceMembers.id,
      userId: workspaceMembers.userId,
      displayName: workspaceMembers.displayName,
      role: workspaceMembers.role,
      joinedAt: workspaceMembers.joinedAt,
      removedAt: workspaceMembers.removedAt,
      version: MEMBER_VERSION_SQL,
    })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspaceId),
        or(
          inArray(workspaceMembers.id, [actorMemberId, targetMemberId]),
          and(isNull(workspaceMembers.removedAt), eq(workspaceMembers.role, WorkspaceRole.OWNER))
        )
      )
    )
    .orderBy(asc(workspaceMembers.id))
    .for('update');
  const members: LockedMember[] = rows.map((row) => ({ ...row, role: toKnownRole(row.role) }));

  const actor = members.find((member) => member.id === actorMemberId);
  if (!actor || actor.removedAt !== null || actor.userId !== actorUserId) {
    throw new MemberAdminError('not_a_member');
  }

  const [prior] = await tx
    .select({ action: auditEvents.action, metadata: auditEvents.metadata })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.workspaceId, workspaceId),
        eq(auditEvents.actorMemberId, actorMemberId),
        inArray(auditEvents.action, [...MEMBER_ADMIN_AUDIT_ACTIONS]),
        sql`${auditEvents.metadata}->>'idempotencyKey' = ${idempotencyKey}`
      )
    )
    .limit(1);
  const priorMetadata = prior ? memberAuditMetadataSchema.safeParse(prior.metadata) : null;
  // The query only matches member-administration actions, so the narrowing below never drops a real record.
  const priorAction = MEMBER_ADMIN_AUDIT_ACTIONS.find((action) => action === prior?.action);
  const priorRequest =
    priorAction && priorMetadata?.success
      ? { action: priorAction, metadata: priorMetadata.data }
      : null;
  if (prior && !priorRequest) {
    throw new MemberAdminError('idempotency_conflict');
  }

  // A retry is answered from the record, but only after the actor passed the live membership check above.
  const target = members.find((member) => member.id === targetMemberId);
  if (!priorRequest && (!target || target.removedAt !== null)) {
    throw new MemberAdminError('member_not_found');
  }

  const [ownerRow] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspaceId),
        isNull(workspaceMembers.removedAt),
        eq(workspaceMembers.role, WorkspaceRole.OWNER)
      )
    );

  return {
    actor,
    // On a replay the target may be gone; the recorded outcome is returned and the target is not used.
    target: target ?? actor,
    activeOwnerCount: ownerRow?.count ?? 0,
    priorRequest,
  };
}

/** Appends the audit row of a finished administration request in the same transaction as the change. */
export async function writeMemberAudit(
  tx: Tx,
  request: MemberAdminActor & { targetMemberId: string },
  action: AuditAction,
  metadata: MemberAuditMetadata
): Promise<void> {
  await tx.insert(auditEvents).values({
    workspaceId: request.workspaceId,
    actorUserId: request.actorUserId,
    actorMemberId: request.actorMemberId,
    action,
    targetType: MEMBER_AUDIT_TARGET_TYPE,
    targetId: request.targetMemberId,
    metadata,
  });
}
