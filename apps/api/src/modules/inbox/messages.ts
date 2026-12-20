import { createHash } from 'node:crypto';
import {
  inboxContacts as contacts,
  inboxContactAliases as aliases,
  inboxConversations as threads,
  inboxMessages as messages,
  inboxOutbox as outbox,
  whatsappTemplates as templates,
  type Database,
} from '@repo/database';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { lockChannel, lockThread, member, nextSequence, project } from './repository';
import type { Receipt, Send, Transaction } from './types';
import { actionState, advances, replyWindow } from './utils';

// Resolve canonical and alternate references under the channel lock, holding ambiguous changes.
async function resolveContact(
  workspaceId: string,
  tx: Transaction,
  input: Receipt,
  whatsapp: boolean
) {
  const { channelId, identityRef } = input;
  const phoneE164 =
    whatsapp && identityRef && /^[1-9][0-9]{6,14}$/.test(identityRef) ? '+' + identityRef : null;
  const proposed = input.aliases ?? [];
  const refs = [
    ...new Set([identityRef ?? '', ...proposed.map((a) => a.aliasRef)].filter(Boolean)),
  ];
  if (!refs.length) return;
  const direct = await tx
    .select({ id: contacts.id })
    .from(contacts)
    .where(
      and(
        eq(contacts.workspaceId, workspaceId),
        eq(contacts.channelId, channelId),
        inArray(contacts.identityRef, refs)
      )
    );
  const indirect = await tx
    .select({ id: aliases.contactId })
    .from(aliases)
    .where(
      and(
        eq(aliases.workspaceId, workspaceId),
        eq(aliases.channelId, channelId),
        inArray(aliases.aliasRef, refs)
      )
    );
  const ids = new Set([...direct, ...indirect].map((r) => r.id));
  if (ids.size > 1 || (!ids.size && !identityRef)) return;
  const [id] = ids;
  const [contact] = id
    ? await tx
        .select()
        .from(contacts)
        .where(
          and(
            eq(contacts.workspaceId, workspaceId),
            eq(contacts.channelId, channelId),
            eq(contacts.id, id)
          )
        )
    : await tx
        .insert(contacts)
        .values({ workspaceId, channelId, identityRef: identityRef!, phoneE164 })
        .returning();
  if (!contact) return;
  if (identityRef && identityRef !== contact.identityRef) {
    await tx
      .update(contacts)
      .set({ identityReviewPending: true })
      .where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.id, contact.id)));
    return;
  }
  for (const alias of [...proposed].sort((a, b) => a.aliasKind.localeCompare(b.aliasKind))) {
    if (alias.aliasRef && alias.aliasRef !== contact.identityRef)
      await tx
        .insert(aliases)
        .values({
          workspaceId,
          channelId,
          contactId: contact.id,
          aliasKind: alias.aliasKind,
          aliasRef: alias.aliasRef,
        })
        .onConflictDoNothing();
  }
  return contact;
}

// Deduplicate live provider items before identity side effects and projection updates.
export function receive(workspaceId: string, db: Database, input: Receipt) {
  return db.transaction(async (tx) => {
    const { channelId, providerMessageId, providerPartIndex = 0, origin, kind } = input;
    const channel = await lockChannel(workspaceId, tx, channelId);
    if (channel.status !== 'connected') throw new Error('channel_disconnected');
    if (origin === 'native_echo' && channel.type === 'whatsapp' && !channel.isCoexistence)
      throw new Error('unexpected_echo');
    const [duplicate] = await tx
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.workspaceId, workspaceId),
          eq(messages.channelId, channelId),
          eq(messages.providerMessageId, providerMessageId),
          eq(messages.providerPartIndex, providerPartIndex)
        )
      );
    if (duplicate) return { status: 'duplicate', id: duplicate.id } as const;
    const contact = await resolveContact(workspaceId, tx, input, channel.type === 'whatsapp');
    if (!contact) return { status: 'held' } as const;
    const receivedAt = new Date();
    const providerCreatedAt =
      input.providerCreatedAt && input.providerCreatedAt <= receivedAt
        ? input.providerCreatedAt
        : receivedAt;
    const [thread] = await tx
      .insert(threads)
      .values({ workspaceId, channelId, contactId: contact.id, sortAt: providerCreatedAt })
      .onConflictDoUpdate({
        target: [threads.workspaceId, threads.channelId, threads.contactId],
        set: { contactId: contact.id },
      })
      .returning();
    const row = await lockThread(workspaceId, tx, thread!.id);
    const chars = Array.from(input.content);
    const [message] = await tx
      .insert(messages)
      .values({
        workspaceId,
        channelId,
        conversationId: row.id,
        seq: await nextSequence(tx),
        providerMessageId,
        providerPartIndex,
        origin,
        direction: origin === 'customer' ? 'incoming' : 'outgoing',
        kind,
        content: chars.slice(0, 10000).join(''),
        contentTruncated: chars.length > 10000,
        providerCreatedAt,
        receivedAt,
      })
      .returning();
    await project(workspaceId, tx, row, message!);
    return { status: 'inserted', id: message!.id, conversationId: row.id } as const;
  });
}

// Replay the stored send before evaluating the current connection and reply window.
export function send(workspaceId: string, db: Database, input: Send) {
  return db.transaction(async (tx) => {
    const { conversationId, memberId, clientMessageId, kind, content, isPrivate } = input;
    await member(workspaceId, tx, memberId);
    const [thread] = await tx
      .select({ channelId: threads.channelId })
      .from(threads)
      .where(and(eq(threads.workspaceId, workspaceId), eq(threads.id, conversationId)));
    if (!thread) throw new Error('not_found');
    const { channelId } = thread;
    const channel = await lockChannel(workspaceId, tx, channelId);
    const payload =
      kind === 'template' ? { name: input.name, language: input.language, content } : { content };
    const requestHash = createHash('sha256')
      .update(JSON.stringify([conversationId, memberId, kind, isPrivate, payload]))
      .digest('hex');
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${workspaceId + clientMessageId},0))`
    );
    const [existing] = await tx
      .select()
      .from(messages)
      .where(
        and(eq(messages.workspaceId, workspaceId), eq(messages.clientMessageId, clientMessageId))
      )
      .for('update');
    if (existing) {
      if (!existing.replayExpiresAt || existing.replayExpiresAt > new Date()) {
        if (existing.requestHash !== requestHash) throw new Error('idempotency_conflict');
        return existing;
      }
      await tx
        .delete(outbox)
        .where(
          and(
            eq(outbox.workspaceId, workspaceId),
            eq(outbox.inboxMessageId, existing.id),
            inArray(outbox.status, ['sent', 'abandoned'])
          )
        );
      await tx
        .update(messages)
        .set({ clientMessageId: null, requestHash: null, replayExpiresAt: null })
        .where(and(eq(messages.workspaceId, workspaceId), eq(messages.id, existing.id)));
    }
    const row = await lockThread(workspaceId, tx, conversationId);
    const now = new Date();
    if (!isPrivate) {
      if (channel.status !== 'connected') throw new Error('channel_disconnected');
      if (kind === 'text' && replyWindow(row.lastIncomingAt, now).status === 'expired')
        throw new Error('window_expired');
      if (channel.type === 'whatsapp') {
        const [contact] = await tx
          .select()
          .from(contacts)
          .where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.id, row.contactId)));
        if (
          !contact?.phoneE164 ||
          contact.phoneE164 !== '+' + contact.identityRef ||
          contact.identityReviewPending
        )
          throw new Error('validation_failed');
      }
      if (kind === 'template') {
        const [approved] = await tx
          .select({ id: templates.id })
          .from(templates)
          .where(
            and(
              eq(templates.workspaceId, workspaceId),
              eq(templates.channelId, channelId),
              eq(templates.name, input.name),
              eq(templates.language, input.language),
              eq(templates.status, 'APPROVED')
            )
          );
        if (channel.type !== 'whatsapp' || !approved) throw new Error('template_not_approved');
      }
    }
    const [msg] = await tx
      .insert(messages)
      .values({
        workspaceId,
        conversationId,
        channelId,
        clientMessageId,
        requestHash,
        kind,
        content,
        isPrivate,
        origin: 'seller',
        direction: 'outgoing',
        senderMemberId: memberId,
        providerCreatedAt: now,
        seq: await nextSequence(tx),
        deliveryStatus: isPrivate ? null : 'pending',
        replayExpiresAt: isPrivate ? sql`now()+interval '30 days'` : null,
      })
      .returning();
    if (!isPrivate)
      await tx.insert(outbox).values({
        workspaceId,
        conversationId,
        inboxMessageId: msg!.id,
        memberId,
        clientMessageId,
        kind,
        requestPayload: payload,
      });
    await project(workspaceId, tx, row, msg!);
    return msg!;
  });
}

// Apply confirmed provider progress once and keep pending or failed sends from clearing Needs Action.
export function delivery(
  workspaceId: string,
  db: Database,
  id: string,
  status: 'sent' | 'delivered' | 'read' | 'failed',
  providerMessageId: string
) {
  return db.transaction(async (tx) => {
    const where = and(
      eq(messages.workspaceId, workspaceId),
      eq(messages.id, id),
      eq(messages.origin, 'seller'),
      eq(messages.isPrivate, false)
    );
    const [msg] = await tx.select().from(messages).where(where).for('update');
    if (!msg || !advances(msg.deliveryStatus, status)) return;
    if (msg.providerMessageId && msg.providerMessageId !== providerMessageId)
      throw new Error('provider_mismatch');
    const accepted = status !== 'failed';
    await tx
      .update(messages)
      .set({
        deliveryStatus: status,
        providerMessageId,
        version: msg.version + 1,
        replayExpiresAt: accepted ? (msg.replayExpiresAt ?? sql`now()+interval '30 days'`) : null,
      })
      .where(where);
    await tx
      .update(outbox)
      .set(
        accepted
          ? {
              status: 'sent',
              providerMessageId,
              requestPayload: null,
              sentAt: sql`coalesce(sent_at,now())`,
            }
          : { status: 'failed' }
      )
      .where(and(eq(outbox.workspaceId, workspaceId), eq(outbox.inboxMessageId, id)));
    if (!accepted || !['pending', 'failed'].includes(msg.deliveryStatus ?? '')) return;
    const row = await lockThread(workspaceId, tx, msg.conversationId);
    if (msg.seq > row.lastHumanReplySeq) row.lastHumanReplySeq = msg.seq;
    if (row.status === 'resolved') row.status = 'open';
    await tx
      .update(threads)
      .set({
        status: row.status,
        lastHumanReplySeq: row.lastHumanReplySeq,
        ...actionState(row),
        version: row.version + 1,
      })
      .where(and(eq(threads.workspaceId, workspaceId), eq(threads.id, row.id)));
  });
}
