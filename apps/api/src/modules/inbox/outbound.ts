import {
  inboxChannels as channels,
  inboxContacts as contacts,
  inboxConversations as threads,
  inboxMessages as messages,
  inboxOutbox as outbox,
  whatsappTemplates as templates,
  workspaceMembers,
  type Database,
} from '@repo/database';
import { and, eq, sql } from 'drizzle-orm';
import type { AdmissionBudget } from './admissionBudget';
import { canonicalPayload, hashMatches } from './canonical';
import { InboxError } from './errors';
import { delivery, submit } from './messages';
import { acceptedAttempt, authorizeInboxActor, lockChannel } from './repository';
import type {
  Message,
  OutboundService,
  RetryContent,
  RetryInput,
  Send,
  StoredPayload,
  Transaction,
} from './types';
import { replyWindow, validTemplateParams } from './utils';

// The template identity kept on the outbox row; params are checked only when they are known.
type TemplateGate = { name: string | null; language: string | null; params: string[] | null };

// Explain which gate blocks a provider send, or undefined when every gate passes.
// A template without retained name and language fails closed.
async function gateFailure(
  workspaceId: string,
  tx: Transaction | Database,
  message: Message,
  template: TemplateGate
) {
  const [context] = await tx
    .select({
      channelStatus: channels.status,
      channelType: channels.type,
      lastIncomingAt: threads.lastIncomingAt,
      identityRef: contacts.identityRef,
      phone: contacts.phoneE164,
      hold: contacts.identityReviewPending,
    })
    .from(messages)
    .innerJoin(
      channels,
      and(eq(channels.workspaceId, messages.workspaceId), eq(channels.id, messages.channelId))
    )
    .innerJoin(
      threads,
      and(eq(threads.workspaceId, messages.workspaceId), eq(threads.id, messages.conversationId))
    )
    .innerJoin(
      contacts,
      and(eq(contacts.workspaceId, threads.workspaceId), eq(contacts.id, threads.contactId))
    )
    .where(and(eq(messages.workspaceId, workspaceId), eq(messages.id, message.id)));
  if (!context || context.channelStatus !== 'connected') return 'channel_disconnected';
  if (context.channelType !== 'whatsapp') return 'window_expired';
  if (!context.phone || context.phone !== '+' + context.identityRef || context.hold)
    return 'validation_failed';
  if (message.kind !== 'template')
    return replyWindow(context.lastIncomingAt, new Date()).status === 'expired'
      ? 'window_expired'
      : undefined;
  if (!template.name || !template.language) return 'template_not_approved';
  const [approved] = await tx
    .select({ components: templates.components })
    .from(templates)
    .where(
      and(
        eq(templates.workspaceId, workspaceId),
        eq(templates.channelId, message.channelId),
        eq(templates.name, template.name),
        eq(templates.language, template.language),
        eq(templates.status, 'APPROVED')
      )
    );
  if (!approved) return 'template_not_approved';
  return template.params === null || validTemplateParams(approved.components, template.params)
    ? undefined
    : 'template_params_invalid';
}

// Report whether an unresolved send could be retried now; the retry route repeats this under locks.
async function retryEligible(workspaceId: string, db: Database, message: Message) {
  if (message.isPrivate || message.partialDelivery) return false;
  const [row] = await db
    .select()
    .from(outbox)
    .where(and(eq(outbox.workspaceId, workspaceId), eq(outbox.inboxMessageId, message.id)));
  if (!row || row.status === 'pending' || row.status === 'sending' || row.status === 'sent')
    return false;
  if (row.retryBlocked || row.partsAccepted > 0) return false;
  if (await acceptedAttempt(workspaceId, db, message.id)) return false;
  // Parameters are proven by the resupplied original on retry, so only identity is checked here.
  return !(await gateFailure(workspaceId, db, message, {
    name: row.templateName,
    language: row.templateLanguage,
    params: null,
  }));
}

// Accept or replay a send and describe it, answering from stored state without a provider call.
// With no sender configured, a new provider send fails closed while notes and replays still work.
export async function sendMessage(
  workspaceId: string,
  db: Database,
  input: Send,
  providerSends: boolean,
  admission?: AdmissionBudget
) {
  const { message, replayed } = await (admission
    ? submit(workspaceId, db, input, providerSends, admission)
    : submit(workspaceId, db, input, providerSends));
  // A retry is offered only when a sender runs and the replay window is still open after the reads.
  const eligible = replayed && providerSends && (await retryEligible(workspaceId, db, message));
  const expired = message.replayExpiresAt !== null && message.replayExpiresAt <= new Date();
  return { message, replayed, retryEligible: eligible && !expired };
}

// The account the original sender's member is bound to now. A resupplied original is hashed with it, so a colleague
// may still retry on proof of the original, while a member rebound to another account no longer matches.
async function senderAccount(workspaceId: string, tx: Transaction, memberId: string) {
  const [row] = await tx
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.id, memberId)));
  return row?.userId ?? null;
}

// Rebuild the canonical payload from resupplied content in the same shape as the original send.
function suppliedPayload(content: RetryContent) {
  return canonicalPayload(content.kind === 'template' ? { ...content, content: '' } : content);
}

// Re-queue the same message row once, under the channel, message and outbox locks.
export function retryMessage(
  workspaceId: string,
  db: Database,
  input: RetryInput,
  providerSends: boolean,
  admission?: AdmissionBudget
) {
  return db.transaction(async (tx) => {
    if (!providerSends) throw new Error('service_unavailable');
    const { conversationId, messageId, content, acknowledgeDuplicate } = input;
    await authorizeInboxActor(workspaceId, tx, input, 'inbox.reply');
    const where = and(
      eq(messages.workspaceId, workspaceId),
      eq(messages.id, messageId),
      eq(messages.conversationId, conversationId),
      eq(messages.origin, 'seller'),
      eq(messages.isPrivate, false)
    );
    const [target] = await tx.select({ channelId: messages.channelId }).from(messages).where(where);
    if (!target) throw new Error('message_not_found');
    await lockChannel(workspaceId, tx, target.channelId);
    const [message] = await tx.select().from(messages).where(where).for('update');
    const [row] = await tx
      .select()
      .from(outbox)
      .where(and(eq(outbox.workspaceId, workspaceId), eq(outbox.inboxMessageId, messageId)))
      .for('update');
    if (!message || !row) throw new Error('retry_not_allowed');
    const unresolved = row.status === 'abandoned' || message.sendAbandoned;
    const eligible =
      (row.status === 'failed' || row.status === 'abandoned') &&
      !row.retryBlocked &&
      row.partsAccepted === 0 &&
      !message.partialDelivery &&
      message.requestHash !== null &&
      (!message.replayExpiresAt || message.replayExpiresAt > new Date());
    if (!eligible) throw new Error('retry_not_allowed');
    let payload = row.requestPayload as StoredPayload | null;
    if (content || !payload) {
      // A retry that cannot read the stored payload must prove it has the original request.
      if (!content) throw new InboxError('validation_failed', { content: 'required' });
      const supplied = suppliedPayload(content);
      const senderMemberId = message.senderMemberId ?? row.memberId;
      const senderUserId = await senderAccount(workspaceId, tx, senderMemberId);
      if (
        !senderUserId ||
        !hashMatches(
          message.requestHash,
          conversationId,
          senderMemberId,
          senderUserId,
          message.kind,
          false,
          supplied
        )
      )
        throw new Error('idempotency_conflict');
      payload = supplied;
    }
    // A provider id kept from an earlier attempt means that copy was accepted; never send another.
    const prior = await acceptedAttempt(workspaceId, tx, messageId);
    if (prior) {
      if (message.providerMessageId === prior.providerMessageId)
        throw new Error('retry_not_allowed');
      await delivery(
        workspaceId,
        tx,
        messageId,
        prior.status as 'sent' | 'delivered' | 'read',
        prior.providerMessageId,
        undefined,
        prior.attempt
      );
      const [settled] = await tx.select().from(messages).where(where);
      // An in-flight newer attempt keeps the message; say so instead of pretending to retry.
      if (settled?.providerMessageId !== prior.providerMessageId)
        throw new Error('retry_not_allowed');
      return settled;
    }
    if (unresolved && !acknowledgeDuplicate)
      throw new InboxError('validation_failed', { acknowledgeDuplicate: 'required' });
    // Identity comes from the retained metadata; a resupplied payload must agree with it.
    if (
      message.kind === 'template' &&
      (payload?.name !== row.templateName || payload?.language !== row.templateLanguage)
    )
      throw new Error(row.templateName ? 'idempotency_conflict' : 'template_not_approved');
    const failure = await gateFailure(workspaceId, tx, message, {
      name: row.templateName,
      language: row.templateLanguage,
      params: payload?.params ?? [],
    });
    if (failure === 'validation_failed')
      throw new InboxError('validation_failed', { recipient: 'blocked' });
    if (failure) throw new Error(failure);
    if (admission) await admission(workspaceId, input.memberId);
    await tx
      .update(outbox)
      .set({
        status: 'pending',
        requestPayload: payload,
        lockedUntil: null,
        lastErrorCode: null,
        providerMessageId: null,
        updatedAt: new Date(),
      })
      .where(and(eq(outbox.workspaceId, workspaceId), eq(outbox.id, row.id)));
    const [updated] = await tx
      .update(messages)
      .set({
        deliveryStatus: 'pending',
        providerErrorCode: null,
        providerMessageId: null,
        sendAbandoned: false,
        replayExpiresAt: null,
        version: sql`${messages.version}+1`,
        updatedAt: new Date(),
      })
      .where(where)
      .returning();
    return updated!;
  });
}

// Bind the send and retry operations to whether a sender is configured to deliver them.
// Production startup always supplies admission; the optional dependency preserves the
// existing isolated domain-test factory without a Redis server.
export function createOutbound(
  providerSends: boolean,
  admission?: AdmissionBudget
): OutboundService {
  return {
    providerSends,
    sendMessage: (workspaceId, db, input) =>
      sendMessage(workspaceId, db, input, providerSends, admission),
    retryMessage: (workspaceId, db, input) =>
      retryMessage(workspaceId, db, input, providerSends, admission),
  };
}
