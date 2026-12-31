import { INBOX_COUNT_CAP, InboxTab } from '@repo/contracts';
import {
  conversationTimelineEvents as events,
  inboxConversations as threads,
  inboxContacts as contacts,
  customers,
  inboxMessages as messages,
  inboxOutbox as outbox,
  inboxSendAttempts as sendAttempts,
  inboxChannels as channels,
  whatsappTemplates as templates,
  inboxConversationReads as reads,
  type Database,
} from '@repo/database';
import { and, desc, eq, gte, ilike, isNull, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { decodeCursor, encodeCursor } from './cursor';
import { WINDOW_MS, SAFETY_MS } from './constants';
import { authorizeInboxActor } from './repository';
import type { SendActor } from './types';
import { searchPattern } from './utils';

type Reader = SendActor & { memberId: string };
type Snapshot = Parameters<Parameters<Database['transaction']>[0]>[0];
// Every inbox read runs in one read-only repeatable-read snapshot, so the actor check and the data share a point in time.
const SNAPSHOT = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

// Revalidate the real session actor (bound user, active member and workspace, current role, claimed inbox.read) in the
// snapshot, then share the same membership baseline across list, detail and counts.
async function memberScope(workspaceId: string, tx: Snapshot, reader: Reader) {
  const { memberId } = reader;
  const actor = await authorizeInboxActor(workspaceId, tx, reader, 'inbox.read', { lock: false });
  const scope = eq(threads.workspaceId, workspaceId);
  const onChannel = and(eq(channels.workspaceId, workspaceId), eq(channels.id, threads.channelId));
  const onRead = and(
    eq(reads.workspaceId, workspaceId),
    eq(reads.memberId, memberId),
    eq(reads.conversationId, threads.id)
  );
  const baseline = sql`greatest(${actor.joinedAt.toISOString()}::timestamptz,${channels.connectedAt})`;
  const unread = sql<boolean>`case when ${reads.id} is null then coalesce(${threads.lastIncomingAt}>${baseline},false) else ${reads.forcedUnread} or ${threads.lastIncomingSeq}>${reads.lastReadSeq} end`;
  const resolved = eq(threads.status, 'resolved');
  return { workspaceId, scope, onChannel, onRead, baseline, unread, resolved };
}
type MemberScope = Awaited<ReturnType<typeof memberScope>>;

// Count exact totals separately so each disjoint unread scan can stop at the badge cap.
async function countRows(
  db: Snapshot,
  { scope, onChannel, onRead, baseline, resolved }: MemberScope
) {
  const [counts] = await db.execute<{
    all: number;
    resolved: number;
    needsAction: number;
    unread: number;
  }>(sql`
 SELECT (SELECT count(*)::int FROM ${threads} WHERE ${scope}) AS "all",
 (SELECT count(*)::int FROM ${threads} WHERE ${scope} AND ${resolved}) AS resolved,
 (SELECT count(*)::int FROM (SELECT 1 FROM ${threads} WHERE ${scope} AND ${threads.needsAction} LIMIT ${INBOX_COUNT_CAP}) waiting) AS "needsAction",
 (SELECT least(count(*),${INBOX_COUNT_CAP})::int FROM (
   (SELECT 1 FROM ${threads} JOIN ${reads} ON ${onRead}
    WHERE ${scope} AND (${reads.forcedUnread} OR ${threads.lastIncomingSeq}>${reads.lastReadSeq})
    LIMIT ${INBOX_COUNT_CAP})
   UNION ALL
   (SELECT 1 FROM ${threads} JOIN ${channels} ON ${onChannel}
    WHERE ${scope} AND ${threads.lastIncomingAt}>${baseline}
    AND NOT EXISTS (SELECT 1 FROM ${reads} WHERE ${onRead})
    LIMIT ${INBOX_COUNT_CAP})
 ) pending) AS unread`);
  return counts!;
}

// Avoid fetching conversation rows for the standalone counts endpoint.
export async function countsForMember(workspaceId: string, db: Database, reader: Reader) {
  return db.transaction(
    async (tx) => countRows(tx, await memberScope(workspaceId, tx, reader)),
    SNAPSHOT
  );
}

// Join only the requesting member's cursor and the workspace's visible contacts.
function conversationRows(db: Snapshot, { workspaceId, onChannel, onRead, baseline }: MemberScope) {
  const unreadCount = sql<number>`greatest(case when ${reads.forcedUnread} then 1 else 0 end,(select count(*)::int from (select 1 from ${messages} m where m.workspace_id=${workspaceId} and m.conversation_id=${threads.id} and m.direction='incoming' and case when ${reads.id} is null then m.provider_created_at>${baseline} else m.seq>${reads.lastReadSeq} end limit 100) pending))`;
  return db
    .select({
      conversation: threads,
      channelType: channels.type,
      forcedUnread: reads.forcedUnread,
      lastReadMessageId: sql<
        string | null
      >`(select m.id from ${messages} m where m.workspace_id=${workspaceId} and m.conversation_id=${threads.id} and m.seq=${reads.lastReadSeq})`,
      unreadCount,
      contact: {
        id: contacts.id,
        displayName: contacts.displayName,
        handle: contacts.handle,
        phone: contacts.phoneE164,
      },
      customer: { id: customers.id, displayName: customers.displayName },
    })
    .from(threads)
    .innerJoin(channels, onChannel)
    .leftJoin(reads, onRead)
    .innerJoin(
      contacts,
      and(eq(contacts.workspaceId, workspaceId), eq(contacts.id, threads.contactId))
    )
    .leftJoin(
      customers,
      and(
        eq(customers.workspaceId, workspaceId),
        eq(customers.id, contacts.customerId),
        isNull(customers.erasedAt)
      )
    );
}

// Detail does not depend on the conversation's position in the list.
export async function detail(workspaceId: string, db: Database, reader: Reader, id: string) {
  return db.transaction(async (tx) => {
    const context = await memberScope(workspaceId, tx, reader);
    const [row] = await conversationRows(tx, context).where(and(context.scope, eq(threads.id, id)));
    if (!row) throw new Error('not_found');
    return row;
  }, SNAPSHOT);
}

// Page a filtered list but keep counts scoped to all conversations for this member.
export async function list(
  workspaceId: string,
  db: Database,
  reader: Reader,
  options: unknown = {}
) {
  // The actor is revalidated first, in the same snapshot as the counts and the page, so they never disagree.
  return db.transaction(async (tx) => {
    const context = await memberScope(workspaceId, tx, reader);
    const { scope, unread, resolved } = context;
    const { tab, q, channelId, from, to, cursor, limit } = z
      .strictObject({
        tab: z.enum(InboxTab).default(InboxTab.ALL),
        q: z.string().optional(),
        channelId: z.uuid().optional(),
        from: z.date().optional(),
        to: z.date().optional(),
        cursor: z.string().max(256).optional(),
        limit: z.int().min(1).max(100).default(30),
      })
      .parse(options);
    const after = cursor
      ? z.object({ t: z.iso.datetime(), id: z.uuid() }).parse(decodeCursor(cursor))
      : null;
    const predicates = {
      all: undefined,
      unread,
      [InboxTab.NEEDS_ACTION]: eq(threads.needsAction, true),
      resolved,
    };
    const counts = await countRows(tx, context);
    const rows = await conversationRows(tx, context)
      .where(
        and(
          scope,
          predicates[tab],
          q !== undefined ? ilike(threads.searchText, searchPattern(q)) : undefined,
          channelId ? eq(threads.channelId, channelId) : undefined,
          from ? gte(threads.sortAt, from) : undefined,
          to ? lt(threads.sortAt, to) : undefined,
          after ? sql`(${threads.sortAt},${threads.id})<(${after.t},${after.id})` : undefined
        )
      )
      .orderBy(desc(threads.sortAt), desc(threads.id))
      .limit(limit + 1);
    const items = rows.slice(0, limit);
    const last = items.at(-1)?.conversation;
    return {
      counts,
      items,
      cursor: rows.length > limit && last ? encodeCursor({ t: last.sortAt, id: last.id }) : null,
    };
  }, SNAPSHOT);
}

// Merge two bounded sequence scans, retaining delivery uncertainty after queue cleanup.
export async function timeline(
  workspaceId: string,
  db: Database,
  reader: Reader,
  conversationId: string,
  before?: bigint,
  limit = 30,
  retryOffered = true
) {
  // Hold one snapshot across the membership check and both keyset scans.
  return db.transaction(async (tx) => {
    await authorizeInboxActor(workspaceId, tx, reader, 'inbox.read', { lock: false });
    z.int().min(1).max(100).parse(limit);
    const [thread] = await tx
      .select({ id: threads.id })
      .from(threads)
      .where(and(eq(threads.workspaceId, workspaceId), eq(threads.id, conversationId)));
    if (!thread) throw new Error('not_found');
    const [posts, activity] = await Promise.all([
      tx
        .select({
          message: messages,
          // A failed or abandoned send may be retried unless a provider-accepted attempt exists.
          // A template is judged by its retained name and language, never a guess; without a
          // stored payload the retry route also requires the original request, proven by its hash.
          retryEligible: sql<boolean>`coalesce(
          not ${messages.isPrivate} and ${messages.requestHash} is not null
          and ${outbox.status} in ('failed','abandoned')
          and not ${outbox.retryBlocked} and ${outbox.partsAccepted}=0
          and not ${messages.partialDelivery}
          and (${messages.replayExpiresAt} is null or ${messages.replayExpiresAt}>now())
          and ${channels.status}='connected' and ${channels.type}='whatsapp'
          and not ${contacts.identityReviewPending} and ${contacts.phoneE164}='+' || ${contacts.identityRef}
          and not exists (
            select 1 from ${sendAttempts} where ${sendAttempts.workspaceId}=${messages.workspaceId}
            and ${sendAttempts.messageId}=${messages.id} and ${sendAttempts.status}<>'failed'
          )
          and case when ${messages.kind}='template' then
            exists (
              select 1 from ${templates} where ${templates.workspaceId}=${messages.workspaceId}
              and ${templates.channelId}=${messages.channelId} and ${templates.status}='APPROVED'
              and ${templates.name}=${outbox.templateName}
              and ${templates.language}=${outbox.templateLanguage}
            )
          else ${threads.lastIncomingAt} + ${WINDOW_MS - SAFETY_MS}::int * interval '1 millisecond' > now() end,
          false)`,
        })
        .from(messages)
        .innerJoin(
          threads,
          and(eq(threads.workspaceId, workspaceId), eq(threads.id, messages.conversationId))
        )
        .innerJoin(
          channels,
          and(eq(channels.workspaceId, workspaceId), eq(channels.id, messages.channelId))
        )
        .innerJoin(
          contacts,
          and(eq(contacts.workspaceId, workspaceId), eq(contacts.id, threads.contactId))
        )
        .leftJoin(
          outbox,
          and(eq(outbox.workspaceId, workspaceId), eq(outbox.inboxMessageId, messages.id))
        )
        .where(
          and(
            eq(messages.workspaceId, workspaceId),
            eq(messages.conversationId, conversationId),
            before === undefined ? undefined : lt(messages.seq, before)
          )
        )
        .orderBy(desc(messages.seq))
        .limit(limit + 1),
      tx
        .select()
        .from(events)
        .where(
          and(
            eq(events.workspaceId, workspaceId),
            eq(events.conversationId, conversationId),
            before === undefined ? undefined : lt(events.seq, before)
          )
        )
        .orderBy(desc(events.seq))
        .limit(limit + 1),
    ]);
    const rows = [
      ...posts.map((post) => ({
        ...post,
        // Without a sender nothing could be dispatched, so no retry is offered.
        retryEligible: retryOffered && post.retryEligible,
        seq: post.message.seq,
      })),
      ...activity.map((event) => ({ event, seq: event.seq })),
    ].sort((a, b) => (a.seq > b.seq ? -1 : 1));
    return {
      items: rows.slice(0, limit),
      cursor: rows.length > limit ? rows[limit - 1]!.seq.toString() : null,
    };
  }, SNAPSHOT);
}
