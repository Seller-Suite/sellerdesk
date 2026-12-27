import { INBOX_COUNT_CAP, InboxTab } from '@repo/contracts';
import {
  conversationTimelineEvents as events,
  inboxConversations as threads,
  inboxContacts as contacts,
  customers,
  inboxMessages as messages,
  inboxOutbox as outbox,
  inboxChannels as channels,
  whatsappTemplates as templates,
  inboxConversationReads as reads,
  type Database,
} from '@repo/database';
import { and, desc, eq, gte, ilike, isNull, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { WINDOW_MS, SAFETY_MS } from './constants';
import { member } from './repository';
import { searchPattern } from './utils';

// Page a filtered list but keep counts scoped to all conversations for this member.
export async function list(
  workspaceId: string,
  db: Database,
  memberId: string,
  options: unknown = {}
) {
  const actor = await member(workspaceId, db, memberId);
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
    ? z
        .object({ t: z.iso.datetime(), id: z.uuid() })
        .parse(JSON.parse(Buffer.from(cursor, 'base64url').toString()))
    : null;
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
  const predicates = {
    all: undefined,
    unread,
    [InboxTab.NEEDS_ACTION]: eq(threads.needsAction, true),
    resolved,
  };
  const [counts] = await db
    .select({
      all: sql<number>`least(${INBOX_COUNT_CAP}::int, count(*))::int`,
      resolved: sql<number>`least(${INBOX_COUNT_CAP}::int, count(*) filter(where ${resolved}))::int`,
      needsAction: sql<number>`least(${INBOX_COUNT_CAP}::int, count(*) filter(where ${threads.needsAction}))::int`,
      unread: sql<number>`least(${INBOX_COUNT_CAP}::int,count(*) filter(where ${unread}))::int`,
    })
    .from(threads)
    .innerJoin(channels, onChannel)
    .leftJoin(reads, onRead)
    .where(scope);
  const unreadCount = sql<number>`greatest(case when ${reads.forcedUnread} then 1 else 0 end,(select count(*)::int from (select 1 from ${messages} m where m.workspace_id=${workspaceId} and m.conversation_id=${threads.id} and m.direction='incoming' and case when ${reads.id} is null then m.provider_created_at>${baseline} else m.seq>${reads.lastReadSeq} end limit 100) pending))`;
  const rows = await db
    .select({
      conversation: threads,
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
    )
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
    cursor:
      rows.length > limit && last
        ? Buffer.from(JSON.stringify({ t: last.sortAt, id: last.id })).toString('base64url')
        : null,
  };
}

// Merge two bounded sequence scans, retaining delivery uncertainty after queue cleanup.
export async function timeline(
  workspaceId: string,
  db: Database,
  memberId: string,
  conversationId: string,
  before?: bigint,
  limit = 30
) {
  await member(workspaceId, db, memberId);
  z.int().min(1).max(100).parse(limit);
  const [thread] = await db
    .select({ id: threads.id })
    .from(threads)
    .where(and(eq(threads.workspaceId, workspaceId), eq(threads.id, conversationId)));
  if (!thread) throw new Error('not_found');
  const [posts, activity] = await Promise.all([
    db
      .select({
        message: messages,
        retryEligible: sql<boolean>`coalesce(
          ${messages.deliveryStatus}='failed' and not ${messages.isPrivate}
          and ${outbox.status}='failed' and ${outbox.requestPayload} is not null
          and not ${outbox.retryBlocked} and ${outbox.partsAccepted}=0
          and not ${messages.partialDelivery} and not ${messages.sendAbandoned}
          and (${messages.replayExpiresAt} is null or ${messages.replayExpiresAt}>now())
          and ${channels.status}='connected'
          and (${channels.type}<>'whatsapp' or (
            not ${contacts.identityReviewPending} and ${contacts.phoneE164}='+' || ${contacts.identityRef}
          ))
          and case when ${messages.kind}='template' then
            ${channels.type}='whatsapp' and exists (
              select 1 from ${templates} where ${templates.workspaceId}=${messages.workspaceId}
              and ${templates.channelId}=${messages.channelId} and ${templates.status}='APPROVED'
              and ${templates.name}=${outbox.requestPayload}->>'name'
              and ${templates.language}=${outbox.requestPayload}->>'language'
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
    db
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
    ...posts.map((post) => ({ ...post, seq: post.message.seq })),
    ...activity.map((event) => ({ event, seq: event.seq })),
  ].sort((a, b) => (a.seq > b.seq ? -1 : 1));
  return {
    items: rows.slice(0, limit),
    cursor: rows.length > limit ? rows[limit - 1]!.seq.toString() : null,
  };
}
