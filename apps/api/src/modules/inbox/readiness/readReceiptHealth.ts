import {
  CHANNEL_STATES,
  WorkspaceStatus,
  isWorkspaceRole,
  permissionsForRole,
  INBOX_CHANNEL_TYPES,
  RECEIPT_ERROR_CODES,
  RECEIPT_HEALTH_RECENT_DEAD_LIMIT,
  RECEIPT_STATES,
  WEBHOOK_KINDS,
  type ReceiptHealth,
} from '@repo/contracts';
import {
  inboxChannels,
  inboxWebhookEvents as receipts,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { and, count, desc, eq, isNull, sql } from 'drizzle-orm';

import {
  FAILED_RECEIPT_STATES,
  READINESS_PERMISSION,
  UNFINISHED_RECEIPT_STATES,
  UUID_PATTERN,
} from './constants';
import { ReceiptHealthRequestError } from './errors';
import type { ReadinessActor, ReadinessConfig } from './types';
import { evaluateReadiness, toReceiptErrorCode } from './utils';

/** Builds a zeroed counter for every member of a closed list. */
function zeroCounts<Key extends string>(keys: readonly Key[]) {
  return Object.fromEntries(keys.map((key) => [key, 0])) as Record<Key, number>;
}

/** Quotes closed-list members for SQL; they are compile-time constants, never request input. */
function literalList(values: readonly string[]) {
  return sql.raw(values.map((value) => `'${value}'`).join(','));
}

// Collapses a stored failure reason to the closed set inside SQL, so grouping stays bounded.
const failureBucket = sql<string>`case when ${receipts.status} in (${literalList(FAILED_RECEIPT_STATES)}) then (case when ${receipts.lastErrorCode} in (${literalList(RECEIPT_ERROR_CODES)}) then ${receipts.lastErrorCode} else 'other' end) else null end`;

/**
 * Reads one workspace's receipt and channel health in a single read-only snapshot. The exact user,
 * member and workspace are re-checked inside that snapshot (active member of an active workspace whose
 * current role grants the permission) before anything is read. Every query is filtered by that
 * workspace; the result carries counts, closed codes and timestamps only, never provider ids,
 * idempotency keys, payloads, contacts or message text.
 */
export async function readReceiptHealth(
  db: Database,
  { workspaceId, memberId, userId }: ReadinessActor,
  config: ReadinessConfig
): Promise<ReceiptHealth> {
  if (![workspaceId, memberId, userId].every((id) => UUID_PATTERN.test(id))) {
    throw new ReceiptHealthRequestError();
  }
  const snapshot = await db.transaction(
    async (tx) => {
      const [member] = await tx
        .select({ role: workspaceMembers.role })
        .from(workspaceMembers)
        .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.id, memberId),
            eq(workspaceMembers.userId, userId),
            isNull(workspaceMembers.removedAt),
            eq(workspaces.status, WorkspaceStatus.ACTIVE)
          )
        );
      if (
        !member ||
        !isWorkspaceRole(member.role) ||
        !permissionsForRole(member.role).includes(READINESS_PERMISSION)
      ) {
        throw new ReceiptHealthRequestError();
      }
      const grouped = await tx
        .select({
          source: receipts.source,
          eventType: receipts.eventType,
          status: receipts.status,
          failure: failureBucket,
          total: count(),
        })
        .from(receipts)
        .where(eq(receipts.workspaceId, workspaceId))
        .groupBy(receipts.source, receipts.eventType, receipts.status, failureBucket);
      const [timing] = await tx
        .select({
          oldestUnfinishedAgeSeconds: sql<
            string | null
          >`floor(extract(epoch from (now() - min(${receipts.receivedAt}) filter (where ${receipts.status} in (${literalList(UNFINISHED_RECEIPT_STATES)})))))`,
          lastProcessedAt: sql<Date | null>`max(${receipts.processedAt})`,
        })
        .from(receipts)
        .where(eq(receipts.workspaceId, workspaceId));
      const dead = await tx
        .select({
          source: receipts.source,
          eventType: receipts.eventType,
          lastErrorCode: receipts.lastErrorCode,
          attempts: receipts.attempts,
          receivedAt: receipts.receivedAt,
          parkedAt: receipts.nextAttemptAt,
        })
        .from(receipts)
        .where(and(eq(receipts.workspaceId, workspaceId), eq(receipts.status, 'dead')))
        .orderBy(desc(receipts.nextAttemptAt), desc(receipts.id))
        .limit(RECEIPT_HEALTH_RECENT_DEAD_LIMIT);
      const channelRows = await tx
        .select({ status: inboxChannels.status, total: count() })
        .from(inboxChannels)
        .where(eq(inboxChannels.workspaceId, workspaceId))
        .groupBy(inboxChannels.status);
      return { grouped, timing, dead, channelRows };
    },
    { accessMode: 'read only', isolationLevel: 'repeatable read' }
  );

  const byStatus = zeroCounts(RECEIPT_STATES);
  const byEventType = zeroCounts(WEBHOOK_KINDS);
  const bySource = zeroCounts(INBOX_CHANNEL_TYPES);
  const failedByError = zeroCounts(RECEIPT_ERROR_CODES);
  const deadByError = zeroCounts(RECEIPT_ERROR_CODES);
  for (const row of snapshot.grouped) {
    byStatus[row.status] += row.total;
    byEventType[row.eventType] += row.total;
    bySource[row.source] += row.total;
    const code = toReceiptErrorCode(row.failure);
    if (row.status === 'failed') failedByError[code] += row.total;
    if (row.status === 'dead') deadByError[code] += row.total;
  }
  const channelStatus = zeroCounts(CHANNEL_STATES);
  for (const row of snapshot.channelRows) channelStatus[row.status] += row.total;

  const receiptCounts = {
    byStatus,
    byEventType,
    bySource,
    failedByError,
    deadByError,
    oldestUnfinishedAgeSeconds:
      snapshot.timing?.oldestUnfinishedAgeSeconds == null
        ? null
        : Math.max(0, Number(snapshot.timing.oldestUnfinishedAgeSeconds)),
    lastProcessedAt: snapshot.timing?.lastProcessedAt
      ? new Date(snapshot.timing.lastProcessedAt).toISOString()
      : null,
  };
  const channels = {
    total: CHANNEL_STATES.reduce((sum, state) => sum + channelStatus[state], 0),
    byStatus: channelStatus,
  };
  return {
    workspaceId,
    generatedAt: new Date().toISOString(),
    ...evaluateReadiness(config, { receipts: receiptCounts, channels }),
    receipts: receiptCounts,
    recentDead: snapshot.dead.map((row) => ({
      source: row.source,
      eventType: row.eventType,
      errorCode: toReceiptErrorCode(row.lastErrorCode),
      attempts: row.attempts,
      receivedAt: row.receivedAt.toISOString(),
      parkedAt: row.parkedAt.toISOString(),
    })),
    channels,
  };
}
