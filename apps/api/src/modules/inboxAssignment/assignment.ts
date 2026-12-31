import {
  isAssignableMemberRole,
  isWorkspaceRole,
  WorkspaceStatus,
  type ConversationAssignment,
  type Permission,
} from '@repo/contracts';
import {
  inboxConversations as conversations,
  workspaceMembers as members,
  workspaces,
  type Database,
} from '@repo/database';
import { and, eq, isNull, sql } from 'drizzle-orm';

import { ORDER_READ_TRANSACTION } from '../orders/constants';
import { RETRYABLE_LOCK_ERROR_CODES } from './constants';
import { AssignmentError } from './errors';
import type {
  AssignmentChangeInput,
  AssignmentChangeOutcome,
  AssignmentReadInput,
  Transaction,
} from './types';
import { effectivePermissions } from './utils';

// Reports whether a database error means a lock or serialization race was lost, looking one cause deep as the driver wraps errors.
function isRetryableLockFailure(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const direct = 'code' in error ? error.code : undefined;
  const wrapped =
    'cause' in error && error.cause && typeof error.cause === 'object' && 'code' in error.cause
      ? error.cause.code
      : undefined;
  return [direct, wrapped].some(
    (code) => typeof code === 'string' && RETRYABLE_LOCK_ERROR_CODES.has(code)
  );
}

// Reads the actor's member row only while it is active, belongs to exactly this user and sits in an active workspace.
async function readActiveActorRole(
  workspaceId: string,
  tx: Transaction,
  actor: { userId: string; memberId: string }
) {
  const [row] = await tx
    .select({ role: members.role })
    .from(members)
    .innerJoin(workspaces, eq(workspaces.id, members.workspaceId))
    .where(
      and(
        eq(members.workspaceId, workspaceId),
        eq(members.id, actor.memberId),
        eq(members.userId, actor.userId),
        isNull(members.removedAt),
        eq(workspaces.status, WorkspaceStatus.ACTIVE)
      )
    );
  return row?.role;
}

// Reads one workspace member only while the membership is active, locking the row so a concurrent removal waits for this transaction.
async function lockActiveMember(workspaceId: string, tx: Transaction, memberId: string) {
  const [row] = await tx
    .select({ id: members.id, role: members.role })
    .from(members)
    .where(
      and(eq(members.workspaceId, workspaceId), eq(members.id, memberId), isNull(members.removedAt))
    )
    .for('share');
  return row;
}

// Locks the workspace row (shared, active only) first so a deletion or suspension waits for this write and a later one is refused.
async function lockActiveWorkspace(workspaceId: string, tx: Transaction) {
  const [row] = await tx
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(and(eq(workspaces.id, workspaceId), eq(workspaces.status, WorkspaceStatus.ACTIVE)))
    .for('share');
  return row;
}

// Locks the actor's own membership row (shared) and refuses unless it still belongs to this user and its role, narrowed by the claimed permissions, holds the permission.
async function lockActorWithPermission(
  workspaceId: string,
  tx: Transaction,
  input: AssignmentChangeInput,
  required: Permission
) {
  const [row] = await tx
    .select({ role: members.role })
    .from(members)
    .where(
      and(
        eq(members.workspaceId, workspaceId),
        eq(members.id, input.memberId),
        eq(members.userId, input.userId),
        isNull(members.removedAt)
      )
    )
    .for('share');
  if (!row || !effectivePermissions(row.role, input.claimedPermissions).includes(required)) {
    throw new AssignmentError('actor_unavailable');
  }
}

// Returns who currently handles the conversation and the assignment revision, read in one consistent snapshot together with
// a fresh check of the exact user, member, workspace status and role; a conversation of another workspace is simply not found.
export async function readAssignment(
  workspaceId: string,
  db: Database,
  input: AssignmentReadInput
): Promise<ConversationAssignment> {
  try {
    return await db.transaction(async (tx) => {
      const role = await readActiveActorRole(workspaceId, tx, input);
      if (!effectivePermissions(role, input.claimedPermissions).includes('inbox.read')) {
        throw new AssignmentError('actor_unavailable');
      }
      const [row] = await tx
        .select({
          conversationId: conversations.id,
          assigneeMemberId: conversations.assigneeMemberId,
          assignmentRevision: conversations.assignmentRevision,
        })
        .from(conversations)
        .where(
          and(
            eq(conversations.workspaceId, workspaceId),
            eq(conversations.id, input.conversationId)
          )
        );
      if (!row) throw new AssignmentError('not_found');
      return row;
    }, ORDER_READ_TRANSACTION);
  } catch (error) {
    if (isRetryableLockFailure(error)) throw new AssignmentError('conflict');
    throw error;
  }
}

// Assigns or unassigns a conversation in one transaction. Locks are taken workspace, actor, conversation, target (the membership
// worker's order). Asking for the handler the conversation already has succeeds without a write, so a retried request after a lost
// response is safe; otherwise the caller's assignment revision must equal the stored one, which also refuses an A to B to A change.
export async function assignConversation(
  workspaceId: string,
  db: Database,
  input: AssignmentChangeInput
): Promise<AssignmentChangeOutcome> {
  try {
    return await db.transaction(async (tx) => {
      if (!(await lockActiveWorkspace(workspaceId, tx))) {
        throw new AssignmentError('actor_unavailable');
      }
      await lockActorWithPermission(workspaceId, tx, input, 'inbox.reply');

      const [row] = await tx
        .select({
          id: conversations.id,
          assigneeMemberId: conversations.assigneeMemberId,
          assignmentRevision: conversations.assignmentRevision,
        })
        .from(conversations)
        .where(
          and(
            eq(conversations.workspaceId, workspaceId),
            eq(conversations.id, input.conversationId)
          )
        )
        .for('update');
      if (!row) throw new AssignmentError('not_found');

      const alreadyAsRequested = row.assigneeMemberId === input.assigneeMemberId;
      if (!alreadyAsRequested && row.assignmentRevision !== input.expectedAssignmentRevision) {
        throw new AssignmentError('conflict', row.assignmentRevision);
      }

      if (input.assigneeMemberId !== null) {
        const target = await lockActiveMember(workspaceId, tx, input.assigneeMemberId);
        if (!target || !isWorkspaceRole(target.role) || !isAssignableMemberRole(target.role)) {
          throw new AssignmentError('assignee_unavailable');
        }
      }

      if (alreadyAsRequested) {
        return {
          result: {
            conversationId: row.id,
            assigneeMemberId: row.assigneeMemberId,
            assignmentRevision: row.assignmentRevision,
            changed: false,
          },
          previousAssigneeMemberId: row.assigneeMemberId,
        };
      }

      // The database trigger moves the revision by exactly one for this assignee change; read back what it stored.
      const [updated] = await tx
        .update(conversations)
        .set({
          assigneeMemberId: input.assigneeMemberId,
          version: sql`${conversations.version} + 1`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(conversations.workspaceId, workspaceId),
            eq(conversations.id, input.conversationId)
          )
        )
        .returning({ assignmentRevision: conversations.assignmentRevision });
      if (!updated) throw new AssignmentError('not_found');
      return {
        result: {
          conversationId: row.id,
          assigneeMemberId: input.assigneeMemberId,
          assignmentRevision: updated.assignmentRevision,
          changed: true,
        },
        previousAssigneeMemberId: row.assigneeMemberId,
      };
    });
  } catch (error) {
    if (isRetryableLockFailure(error)) throw new AssignmentError('conflict');
    throw error;
  }
}
