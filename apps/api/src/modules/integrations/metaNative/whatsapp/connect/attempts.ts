import {
  CONNECT_TICKET_TTL_MINUTES,
  isWorkspaceRole,
  roleHasPermission,
  WorkspaceStatus,
  type ConnectFailureReason,
  type ConnectState,
} from '@repo/contracts';
import {
  inboxChannelCredentials,
  inboxChannels,
  inboxConnectAttempts as attempts,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { and, eq, gt, inArray, isNull, sql } from 'drizzle-orm';

import type { Transaction } from './types';

export type ConnectAttemptRow = typeof attempts.$inferSelect;
type Executor = Database | Transaction;

/** Attempt states that may still be talking to the provider; a new attempt waits until none is left. */
export const UNRESOLVED_STATES = ['calling_provider', 'unknown'] as const;

/** Records a new open attempt bound to the member and the signed-in user; only the ticket hash is stored and expiry is set by the database clock. */
export async function insertAttempt(
  db: Executor,
  values: {
    workspaceId: string;
    memberId: string;
    actorUserId: string;
    reconnectChannelId: string | null;
    ticketHash: string;
    returnTarget: 'web' | 'native';
  }
) {
  const [row] = await db
    .insert(attempts)
    .values({
      ...values,
      channelType: 'whatsapp',
      status: 'open',
      expiresAt: sql`now() + make_interval(mins => ${CONNECT_TICKET_TTL_MINUTES})`,
    })
    .returning();
  return row!;
}

/** Consumes a ticket with one conditional update, scoped to the workspace and channel type; zero rows means unusable. */
export async function consumeAttempt(
  db: Executor,
  { workspaceId, ticketHash }: { workspaceId: string; ticketHash: string }
) {
  const [row] = await db
    .update(attempts)
    .set({ status: 'calling_provider', consumedAt: sql`now()`, updatedAt: sql`now()` })
    .where(
      and(
        eq(attempts.ticketHash, ticketHash),
        eq(attempts.workspaceId, workspaceId),
        eq(attempts.channelType, 'whatsapp'),
        eq(attempts.status, 'open'),
        // A row without a recorded user never authorizes a completion.
        sql`${attempts.actorUserId} is not null`,
        gt(attempts.expiresAt, sql`now()`)
      )
    )
    .returning();
  return row;
}

/** Ends a consumed attempt exactly once; the status guard makes a second finish a no-op that reports false. */
export async function finishAttempt(
  db: Executor,
  attempt: Pick<ConnectAttemptRow, 'id' | 'workspaceId'>,
  outcome: {
    status: Extract<ConnectState, 'completed' | 'failed' | 'unknown' | 'cancelled'>;
    failureReason: ConnectFailureReason | null;
    resultChannelId: string | null;
  }
) {
  const rows = await db
    .update(attempts)
    .set({ ...outcome, updatedAt: sql`now()` })
    .where(
      and(
        eq(attempts.id, attempt.id),
        eq(attempts.workspaceId, attempt.workspaceId),
        eq(attempts.status, 'calling_provider')
      )
    )
    .returning({ id: attempts.id });
  return rows.length === 1;
}

/**
 * Reads a WhatsApp attempt in one statement that joins it to its member and workspace and share-locks all three rows,
 * so the answer reflects one consistent snapshot: the attempt must be the one this user and member started, the member
 * still active and bound to that user, the workspace active, and the role holding `channels.manage`. `expired` is
 * derived for an open attempt past its expiry. Anything else, including a concurrent removal or demotion, reads as absent.
 */
export async function findAttemptForActor(
  db: Executor,
  {
    workspaceId,
    memberId,
    actorUserId,
    attemptId,
  }: { workspaceId: string; memberId: string; actorUserId: string; attemptId: string }
) {
  const [row] = await db
    .select({
      attemptId: attempts.id,
      channelType: attempts.channelType,
      status: sql<ConnectState>`case when ${attempts.status} = 'open' and ${attempts.expiresAt} <= now() then 'expired' else ${attempts.status} end`,
      failureReason: attempts.failureReason,
      resultChannelId: attempts.resultChannelId,
      expiresAt: attempts.expiresAt,
      role: workspaceMembers.role,
    })
    .from(attempts)
    .innerJoin(
      workspaceMembers,
      and(
        eq(workspaceMembers.workspaceId, attempts.workspaceId),
        eq(workspaceMembers.id, attempts.memberId)
      )
    )
    .innerJoin(workspaces, eq(workspaces.id, attempts.workspaceId))
    .where(
      and(
        eq(attempts.id, attemptId),
        eq(attempts.workspaceId, workspaceId),
        eq(attempts.channelType, 'whatsapp'),
        eq(attempts.memberId, memberId),
        eq(attempts.actorUserId, actorUserId),
        eq(workspaceMembers.userId, actorUserId),
        isNull(workspaceMembers.removedAt),
        eq(workspaces.status, WorkspaceStatus.ACTIVE)
      )
    )
    .for('share');
  if (!row || !isWorkspaceRole(row.role) || !roleHasPermission(row.role, 'channels.manage')) {
    return undefined;
  }
  const { role: _role, ...attempt } = row;
  return attempt;
}

/** Loads a WhatsApp channel of the workspace that a reconnect may target. */
export async function findWhatsappChannel(db: Executor, workspaceId: string, channelId: string) {
  const [row] = await db
    .select({ id: inboxChannels.id })
    .from(inboxChannels)
    .where(
      and(
        eq(inboxChannels.workspaceId, workspaceId),
        eq(inboxChannels.id, channelId),
        eq(inboxChannels.type, 'whatsapp')
      )
    );
  return row;
}

/**
 * Decides from the database, not from claims, whether the member row still belongs to the user, is active, sits in an
 * active workspace and holds `channels.manage`. With `lock` the rows are share-locked until the transaction ends, so a
 * concurrent removal, rebind or demotion waits for it instead of slipping in after the check.
 */
export async function authorizeActor(
  db: Executor,
  {
    workspaceId,
    memberId,
    actorUserId,
    lock = false,
  }: { workspaceId: string; memberId: string; actorUserId: string | null; lock?: boolean }
) {
  if (!actorUserId) return false;
  const query = db
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspaceId),
        eq(workspaceMembers.id, memberId),
        eq(workspaceMembers.userId, actorUserId),
        isNull(workspaceMembers.removedAt),
        eq(workspaces.status, WorkspaceStatus.ACTIVE)
      )
    );
  const [row] = await (lock ? query.for('share') : query);
  return !!row && isWorkspaceRole(row.role) && roleHasPermission(row.role, 'channels.manage');
}

/** Cancels every still-open WhatsApp ticket of the workspace, so only the newest link can complete. */
export async function supersedeOpenAttempts(
  db: Executor,
  { workspaceId }: { workspaceId: string }
) {
  await db
    .update(attempts)
    .set({ status: 'cancelled', failureReason: 'superseded', updatedAt: sql`now()` })
    .where(
      and(
        eq(attempts.workspaceId, workspaceId),
        eq(attempts.channelType, 'whatsapp'),
        eq(attempts.status, 'open')
      )
    );
}

/** Reports whether any WhatsApp attempt of the workspace may still be talking to the provider. */
export async function hasUnresolvedAttempt(db: Executor, workspaceId: string) {
  const rows = await db
    .select({ id: attempts.id })
    .from(attempts)
    .where(
      and(
        eq(attempts.workspaceId, workspaceId),
        eq(attempts.channelType, 'whatsapp'),
        inArray(attempts.status, UNRESOLVED_STATES)
      )
    )
    .limit(1);
  return rows.length > 0;
}

/** Records the channel an attempt created, only while the attempt still owns the provider call; false means it was resolved elsewhere. */
export async function recordAttemptChannel(
  db: Executor,
  attempt: Pick<ConnectAttemptRow, 'id' | 'workspaceId'>,
  channelId: string
) {
  const rows = await db
    .update(attempts)
    .set({ resultChannelId: channelId, updatedAt: sql`now()` })
    .where(
      and(
        eq(attempts.id, attempt.id),
        eq(attempts.workspaceId, attempt.workspaceId),
        eq(attempts.status, 'calling_provider')
      )
    )
    .returning({ id: attempts.id });
  return rows.length === 1;
}

/**
 * Cancels the still-open tickets that target a channel being disconnected. Only `open` ones: no provider call has
 * started for them. An attempt that is `calling_provider` or `unknown` may already have changed things at the
 * provider, and a local disconnect cannot cancel that, so it is never touched here.
 */
export async function cancelOpenAttemptsForChannel(
  db: Executor,
  { workspaceId, channelId }: { workspaceId: string; channelId: string }
) {
  await db
    .update(attempts)
    .set({ status: 'cancelled', failureReason: 'superseded', updatedAt: sql`now()` })
    .where(
      and(
        eq(attempts.workspaceId, workspaceId),
        eq(attempts.channelType, 'whatsapp'),
        eq(attempts.status, 'open'),
        eq(attempts.reconnectChannelId, channelId)
      )
    );
}

/** Reports whether the attempt still owns the provider call, that is, nobody has resolved or cancelled it since it was consumed. */
export async function isAttemptOwned(
  db: Executor,
  attempt: Pick<ConnectAttemptRow, 'id' | 'workspaceId'>
) {
  const rows = await db
    .select({ id: attempts.id })
    .from(attempts)
    .where(
      and(
        eq(attempts.id, attempt.id),
        eq(attempts.workspaceId, attempt.workspaceId),
        eq(attempts.status, 'calling_provider')
      )
    );
  return rows.length === 1;
}

/** Locks a WhatsApp channel of the workspace for update and returns it, or undefined when there is none; callers lock channels before attempts. */
export async function lockWhatsappChannel(tx: Transaction, workspaceId: string, channelId: string) {
  const [row] = await tx
    .select()
    .from(inboxChannels)
    .where(
      and(
        eq(inboxChannels.workspaceId, workspaceId),
        eq(inboxChannels.id, channelId),
        eq(inboxChannels.type, 'whatsapp')
      )
    )
    .for('update');
  return row;
}

/** Drops a channel's credentials and marks it disconnected with a new generation, inside the caller's transaction. */
export async function disconnectChannelRow(
  tx: Transaction,
  workspaceId: string,
  channelId: string
) {
  await tx
    .delete(inboxChannelCredentials)
    .where(
      and(
        eq(inboxChannelCredentials.workspaceId, workspaceId),
        eq(inboxChannelCredentials.channelId, channelId)
      )
    );
  await tx
    .update(inboxChannels)
    .set({ status: 'disconnected', updatedAt: new Date(), version: sql`version+1` })
    .where(and(eq(inboxChannels.workspaceId, workspaceId), eq(inboxChannels.id, channelId)));
}
