import {
  inboxConversations as threads,
  inboxChannels as channels,
  inboxConversationReads as reads,
  inboxMessages as messages,
  type Database,
} from '@repo/database';
import { and, eq, sql } from 'drizzle-orm';
import { authorizeInboxActor, lockThread, member } from './repository';
import type { Command, SendActor } from './types';
import { actionState } from './utils';

// Serialize read cursors and manual status changes with message insertion. A read (opening or arrival) is a mounted automatic
// write, so it must carry the authenticated session actor, which is revalidated under the workspace then member lock before
// the thread is locked; the other commands still check only that the member is active.
export function command(
  workspaceId: string,
  db: Database,
  memberId: string,
  conversationId: string,
  command: Command,
  throughMessageId?: string,
  sessionActor?: SendActor
) {
  return db.transaction(async (tx) => {
    if (command === 'read' || command === 'arrival') {
      if (!sessionActor) throw new Error('forbidden');
      await authorizeInboxActor(workspaceId, tx, { memberId, ...sessionActor }, 'inbox.reply');
    }
    const actor = await member(workspaceId, tx, memberId);
    const row = await lockThread(workspaceId, tx, conversationId);
    if (command === 'read' || command === 'arrival' || command === 'unread') {
      const scope = and(
        eq(messages.workspaceId, workspaceId),
        eq(messages.conversationId, conversationId)
      );
      let target = row.lastIncomingSeq;
      const forcedUnread = command === 'unread';
      if (forcedUnread) {
        const [channel] = await tx
          .select()
          .from(channels)
          .where(and(eq(channels.workspaceId, workspaceId), eq(channels.id, row.channelId)));
        const baseline = new Date(
          Math.max(actor.joinedAt.getTime(), channel?.connectedAt?.getTime() ?? 0)
        );
        const incoming = and(scope, eq(messages.direction, 'incoming'));
        const [first] = await tx
          .select({
            seq: sql<
              string | null
            >`min(seq) filter(where provider_created_at > ${baseline.toISOString()})`,
          })
          .from(messages)
          .where(incoming);
        if (first?.seq) {
          const [cut] = await tx
            .select({ seq: sql<string>`coalesce(max(seq),0)` })
            .from(messages)
            .where(and(incoming, sql`seq < ${first.seq}`));
          target = BigInt(cut!.seq);
        }
      } else if (throughMessageId) {
        const [message] = await tx
          .select({ seq: messages.seq })
          .from(messages)
          .where(and(scope, eq(messages.id, throughMessageId)));
        if (!message) throw new Error('message_not_found');
        target = message.seq;
      }
      const lastReadAt = forcedUnread ? null : new Date();
      await tx
        .insert(reads)
        .values({
          workspaceId,
          memberId,
          conversationId,
          lastReadSeq: target,
          forcedUnread,
          lastReadAt,
        })
        .onConflictDoUpdate({
          target: [reads.workspaceId, reads.memberId, reads.conversationId],
          set: forcedUnread
            ? { forcedUnread: true }
            : {
                lastReadSeq: sql`greatest(${reads.lastReadSeq},excluded.last_read_seq)`,
                lastReadAt,
                forcedUnread: command === 'arrival' ? sql`${reads.forcedUnread}` : false,
                updatedAt: new Date(),
              },
        });
      return;
    }
    if (command === 'resolve') {
      row.status = 'resolved';
      row.needsActionManual = false;
      row.needsActionClearedThroughSeq = row.lastIncomingSeq;
    } else if (command === 'reopen') row.status = 'open';
    else {
      if (command === 'flag' && row.status === 'resolved') throw new Error('validation_failed');
      row.needsActionManual = command === 'flag';
    }
    await tx
      .update(threads)
      .set({
        ...actionState(row),
        status: row.status,
        snoozedUntil: row.status === 'snoozed' ? row.snoozedUntil : null,
        needsActionManual: row.needsActionManual,
        needsActionClearedThroughSeq: row.needsActionClearedThroughSeq,
        updatedAt: new Date(),
        version: row.version + 1,
      })
      .where(and(eq(threads.workspaceId, workspaceId), eq(threads.id, conversationId)));
  });
}
