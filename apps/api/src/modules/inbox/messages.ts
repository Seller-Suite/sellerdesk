import {
  inboxContacts as contacts,
  inboxContactAliases as aliases,
  inboxConversations as threads,
  inboxMessages as messages,
  type Database,
} from '@repo/database';
import { and, eq, inArray } from 'drizzle-orm';
import { lockChannel, lockThread, nextSequence, project } from './repository';
import type { Receipt, Transaction } from './types';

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
