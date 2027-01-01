import {
  type Database,
  inboxWebhookEvents as receipts,
  inboxMessages as messages,
  inboxSendAttempts as attempts,
} from '@repo/database';
import { and, eq, inArray, sql, or, lte } from 'drizzle-orm';
import { EVENT } from '../provider/providerEvents';
import { delivery, receiveReceipt } from '../messages';
import { lockChannel } from '../repository';

type Claim = typeof receipts.$inferSelect;
const BACKOFF = [30, 120, 600, 3600, 21600];

// Optionally limits a claim to one channel's receipt for one provider event, so a local helper never touches unrelated receipts.
export type ClaimScope = { channelId: string; providerEventRef: string };

// Count every claim, including crashed workers, and use its attempt as a fencing token.
export function claim(db: Database, only?: ClaimScope) {
  return db.transaction(async (tx) => {
    const [candidate] = await tx
      .select({ id: receipts.id })
      .from(receipts)
      .where(
        and(
          eq(receipts.source, 'whatsapp'),
          only ? eq(receipts.channelId, only.channelId) : undefined,
          only ? eq(receipts.providerEventRef, only.providerEventRef) : undefined,
          or(
            and(
              inArray(receipts.status, ['pending', 'failed']),
              lte(receipts.nextAttemptAt, sql`now()`)
            ),
            and(eq(receipts.status, 'processing'), lte(receipts.lockedUntil, sql`now()`))
          )
        )
      )
      .orderBy(receipts.nextAttemptAt, receipts.id)
      .limit(1)
      .for('update', { skipLocked: true });
    if (!candidate) return;
    const [row] = await tx
      .update(receipts)
      .set({
        attempts: sql`attempts+1`,
        status: 'processing',
        lockedUntil: sql`now()+interval '60 seconds'`,
      })
      .where(eq(receipts.id, candidate.id))
      .returning();
    return row;
  });
}

// Guard every terminal and retry transition against a newly acquired lease.
function owns(row: Claim) {
  return and(
    eq(receipts.workspaceId, row.workspaceId),
    eq(receipts.channelId, row.channelId),
    eq(receipts.id, row.id),
    eq(receipts.status, 'processing'),
    eq(receipts.attempts, row.attempts),
    sql`${receipts.lockedUntil}>clock_timestamp()`
  );
}

// Use the same channel-first lock order as inbound and send transactions.
async function apply(db: Database, row: Claim) {
  const { workspaceId, channelId, providerEventRef: providerMessageId } = row;
  const { payload } = EVENT.parse({
    route: channelId,
    ref: providerMessageId,
    payload: row.payloadRedacted,
  });
  if (payload.type !== row.eventType) throw new Error('invalid_receipt');
  if (payload.type !== 'message_status') {
    const results = await receiveReceipt(
      workspaceId,
      db,
      row.id,
      payload.parts.map((part) => ({
        ...part,
        channelId,
        providerMessageId,
        identityRef: payload.identityRef,
        aliases: payload.aliases,
        origin: payload.type === 'echo_message' ? 'native_echo' : 'customer',
        providerCreatedAt: payload.timestamp ? new Date(payload.timestamp) : undefined,
      })),
      row.attempts
    );
    return results.some((item) => item.status === 'held') ? 'identity_held' : 'processed';
  }
  return db.transaction(async (tx) => {
    const channel = await lockChannel(workspaceId, tx, channelId);
    if (channel.type !== row.source) throw new Error('invalid_channel');
    const [current] = await tx
      .select({ id: receipts.id })
      .from(receipts)
      .where(owns(row))
      .for('update');
    if (!current) return 'retired' as const;
    // A retry clears the message's provider id, so an older attempt's receipt resolves through
    // the recorded attempt instead.
    const [holder] = await tx
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.workspaceId, workspaceId),
          eq(messages.channelId, channelId),
          eq(messages.providerMessageId, providerMessageId),
          eq(messages.origin, 'seller'),
          eq(messages.isPrivate, false)
        )
      );
    const [earlier] = holder
      ? []
      : await tx
          .select({ id: attempts.messageId })
          .from(attempts)
          .where(
            and(
              eq(attempts.workspaceId, workspaceId),
              eq(attempts.channelId, channelId),
              eq(attempts.providerMessageId, providerMessageId)
            )
          );
    const target = holder ?? earlier;
    if (!target) return 'status_held' as const;
    await delivery(workspaceId, tx, target.id, payload.status, providerMessageId, payload.error);
    await tx
      .update(receipts)
      .set({
        status: 'done',
        lockedUntil: null,
        processedAt: new Date(),
        lastErrorCode: null,
        payloadRedacted: null,
      })
      .where(eq(receipts.id, row.id));
    return 'processed' as const;
  });
}

// Park repeated failures without emitting provider content or database exceptions.
export async function drainOne(db: Database, only?: ClaimScope) {
  const row = await claim(db, only);
  if (!row) return false;
  const outcome =
    row.attempts > BACKOFF.length + 1
      ? 'lease_expired'
      : await apply(db, row).catch(() => 'invalid_receipt');
  if (outcome === 'processed') {
    // Both apply paths return success only after the fenced receipt transaction commits.
    console.info('inbox.drain.processed');
    const lag = Date.now() - (row.receivedAt instanceof Date ? row.receivedAt.getTime() : NaN);
    if (Number.isFinite(lag)) console.info('inbox.webhook.lag_ms', { value: Math.max(0, lag) });
  } else if (outcome !== 'retired') {
    const delay = BACKOFF[row.attempts - 1];
    const changed = await db
      .update(receipts)
      .set({
        status: delay ? 'failed' : 'dead',
        lockedUntil: null,
        lastErrorCode: outcome,
        nextAttemptAt: sql`now()+${delay ?? 0} * interval '1 second'`,
      })
      .where(owns(row))
      .returning({ id: receipts.id });
    if (!delay && changed.length) console.warn('inbox.webhook.dead', { errorCode: outcome });
  }
  return true;
}

// Poll serially and let shutdown await in-flight work.
export function startDrain(db: Database) {
  let stopped = false;
  const running = (async () => {
    while (!stopped) {
      const busy = await drainOne(db).catch(() => {
        console.warn('inbox.webhook.drain_failed');
        return false;
      });
      if (!busy) await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  })();
  return () => {
    stopped = true;
    return running;
  };
}
