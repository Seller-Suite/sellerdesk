import {
  inboxWebhookEvents as receipts,
  inboxContacts as contacts,
  inboxContactAliases as aliases,
  inboxConversations as threads,
  inboxMessages as messages,
  inboxOutbox as outbox,
  inboxSendAttempts as attempts,
  whatsappTemplates as templates,
  type Database,
} from '@repo/database';
import { and, desc, eq, inArray, sql, or, isNull } from 'drizzle-orm';
import {
  acceptedAttempt,
  authorizeInboxActor,
  lockChannel,
  lockThread,
  nextSequence,
  previewFields,
  project,
} from './repository';
import type { AdmissionBudget } from './admissionBudget';
import { canonicalHash, canonicalPayload, hashMatches } from './canonical';
import { InboxError } from './errors';
import type { Message, Receipt, Send, Transaction } from './types';
import {
  actionState,
  advances,
  preview,
  replyWindow,
  providerTime,
  validTemplateParams,
} from './utils';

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
  return db.transaction((tx) => receivePart(workspaceId, tx, input, new Date()));
}

// Commit every normalized part with the claimed receipt, or roll back the entire batch.
export function receiveReceipt(
  workspaceId: string,
  db: Database,
  receiptId: string,
  parts: Receipt[],
  attempt?: number
) {
  return db.transaction(async (tx) => {
    const first = parts[0];
    if (!first) throw new Error('invalid_receipt');
    const channel = await lockChannel(workspaceId, tx, first.channelId);
    const where = and(
      eq(receipts.workspaceId, workspaceId),
      eq(receipts.id, receiptId),
      eq(receipts.channelId, first.channelId)
    );
    // A valid claim holds the row lock through commit, even if processing outlasts the lease.
    const claim = and(
      where,
      attempt === undefined
        ? undefined
        : and(eq(receipts.attempts, attempt), sql`${receipts.lockedUntil}>clock_timestamp()`)
    );
    const [receipt] = await tx.select().from(receipts).where(claim).for('update');
    if (
      !receipt ||
      receipt.status !== 'processing' ||
      receipt.source !== channel.type ||
      receipt.providerEventRef !== first.providerMessageId ||
      receipt.eventType !== (first.origin === 'customer' ? 'inbound_message' : 'echo_message')
    )
      throw new Error('invalid_receipt');
    const results: Awaited<ReturnType<typeof receivePart>>[] = [];
    for (const [index, part] of parts.entries()) {
      if (
        part.channelId !== first.channelId ||
        part.providerMessageId !== first.providerMessageId ||
        part.origin !== first.origin ||
        part.identityRef !== first.identityRef ||
        JSON.stringify(part.aliases) !== JSON.stringify(first.aliases) ||
        (part.providerPartIndex ?? index) !== index
      )
        throw new Error('invalid_receipt');
      const result = await receivePart(
        workspaceId,
        tx,
        { ...part, providerPartIndex: index },
        receipt.receivedAt
      );
      if (result.status === 'held') {
        if (results.some((item) => item.status === 'inserted')) throw new Error('invalid_receipt');
        // Leave the claim with the drain so it can schedule backoff without losing the contact hold.
        return [...results, result];
      }
      results.push(result);
    }
    await tx
      .update(receipts)
      .set({
        status: 'done',
        payloadRedacted: null,
        processedAt: new Date(),
        lockedUntil: null,
        lastErrorCode: null,
      })
      .where(where);
    return results;
  });
}

// Use the original receipt time even when the drain runs late.
async function receivePart(workspaceId: string, tx: Transaction, input: Receipt, receivedAt: Date) {
  const { channelId, providerMessageId, providerPartIndex = 0, origin, kind } = input;
  const channel = await lockChannel(workspaceId, tx, channelId);
  // Health errors block sends, but the provider can still deliver inbound events.
  if (channel.status === 'disconnected') throw new Error('channel_disconnected');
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
  if (origin === 'native_echo') {
    // After a retry the message no longer holds an earlier attempt's id; its attempt row still does.
    const [sent] = await tx
      .select({ id: attempts.messageId })
      .from(attempts)
      .where(
        and(
          eq(attempts.workspaceId, workspaceId),
          eq(attempts.channelId, channelId),
          eq(attempts.providerMessageId, providerMessageId)
        )
      );
    if (sent && providerPartIndex === 0) return { status: 'duplicate', id: sent.id } as const;
  }
  const contact = await resolveContact(workspaceId, tx, input, channel.type === 'whatsapp');
  if (!contact) return { status: 'held' } as const;
  const providerCreatedAt = providerTime(input.providerCreatedAt, receivedAt);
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
}

// Replay the stored send before evaluating the current connection and reply window.
export async function send(workspaceId: string, db: Database, input: Send) {
  return (await submit(workspaceId, db, input)).message;
}

// Report whether the stored send was replayed so routes can answer 200 instead of 202.
// With providerSends off, a new provider send is refused before any row is written.
export function submit(
  workspaceId: string,
  db: Database,
  input: Send,
  providerSends = true,
  admission?: AdmissionBudget
) {
  return db.transaction(async (tx) => {
    const { conversationId, memberId, actorUserId, clientMessageId, kind, content, isPrivate } =
      input;
    // First of all, before any read or write and so before a replay: the actor is the current, authorised session user.
    await authorizeInboxActor(workspaceId, tx, input, 'inbox.reply');
    const [thread] = await tx
      .select({ channelId: threads.channelId })
      .from(threads)
      .where(and(eq(threads.workspaceId, workspaceId), eq(threads.id, conversationId)));
    if (!thread) throw new Error('not_found');
    const { channelId } = thread;
    const channel = await lockChannel(workspaceId, tx, channelId);
    const payload = canonicalPayload(input);
    const requestHash = canonicalHash(
      conversationId,
      memberId,
      actorUserId,
      kind,
      isPrivate,
      payload
    );
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${(workspaceId + clientMessageId).toLowerCase()},0))`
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
        if (
          !hashMatches(
            existing.requestHash,
            conversationId,
            memberId,
            actorUserId,
            kind,
            isPrivate,
            payload
          )
        )
          throw new Error('idempotency_conflict');
        return { message: existing, replayed: true };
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
    if (!isPrivate && !providerSends) throw new Error('service_unavailable');
    if (!isPrivate) {
      if (channel.status !== 'connected') throw new Error('channel_disconnected');
      // Instagram provider sends stay blocked until the Instagram slice ships (Q-DB-9).
      if (channel.type !== 'whatsapp') throw new Error('window_expired');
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
          throw new InboxError('validation_failed', { recipient: 'blocked' });
      }
      if (kind === 'template') {
        const [approved] = await tx
          .select({ components: templates.components })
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
        if (!validTemplateParams(approved.components, input.params))
          throw new Error('template_params_invalid');
      }
    }
    if (!isPrivate && admission) await admission(workspaceId, memberId);
    const [msg] = await tx
      .insert(messages)
      .values({
        workspaceId,
        conversationId,
        channelId,
        clientMessageId,
        requestHash,
        kind,
        // Persist only the display label for bodyless templates. The canonical payload
        // above stays unchanged and is discarded on acceptance.
        content:
          kind === 'template' && !content.trim() ? preview(kind, content, input.name) : content,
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
        // Template identity outlives the payload; parameters are never stored outside it.
        templateName: kind === 'template' ? input.name : null,
        templateLanguage: kind === 'template' ? input.language : null,
      });
    await project(workspaceId, tx, row, msg!, kind === 'template' ? input.name : undefined);
    return { message: msg!, replayed: false };
  });
}

// Apply confirmed provider progress once and keep pending or failed sends from clearing Needs Action.
// Each provider id is tied to the send attempt that produced it. A receipt for an older attempt is
// recorded on that attempt and never settles the message while a newer attempt is in flight or its
// outcome is unknown; a definitive failure of the newest attempt falls back to the best earlier acceptance.
export function delivery(
  workspaceId: string,
  db: Database | Transaction,
  id: string,
  status: 'sent' | 'delivered' | 'read' | 'failed',
  providerMessageId: string,
  errorCode?: string,
  attempt?: number
) {
  return db.transaction(async (tx) => {
    const where = and(
      eq(messages.workspaceId, workspaceId),
      eq(messages.id, id),
      eq(messages.origin, 'seller'),
      eq(messages.isPrivate, false)
    );
    const [target] = await tx.select({ channelId: messages.channelId }).from(messages).where(where);
    if (!target) return;
    await lockChannel(workspaceId, tx, target.channelId);
    const [msg] = await tx.select().from(messages).where(where).for('update');
    if (!msg) return;
    const [queued] = await tx
      .select()
      .from(outbox)
      .where(and(eq(outbox.workspaceId, workspaceId), eq(outbox.inboxMessageId, id)))
      .for('update');
    const [known] = await tx
      .select()
      .from(attempts)
      .where(
        and(
          eq(attempts.workspaceId, workspaceId),
          eq(attempts.channelId, msg.channelId),
          eq(attempts.providerMessageId, providerMessageId)
        )
      );
    if (known && known.messageId !== id) throw new Error('provider_mismatch');
    const accepted = status !== 'failed';
    const ownsMessage = msg.providerMessageId === providerMessageId;
    const live = attempt ?? known?.attempt;
    // An id may take over a message that holds none, but a receipt for an earlier attempt only
    // when it is an acceptance, and never while a newer attempt is claimed and in flight or was
    // abandoned with an unknown outcome: that warning is cleared only by the newest attempt itself.
    const newerUnresolved =
      live !== undefined &&
      !!queued &&
      live < queued.attempts &&
      (queued.status === 'sending' || queued.status === 'abandoned');
    const idle = !newerUnresolved;
    // A failed attempt is revived only by a status that advances it, never by a repeated acceptance.
    const revivable =
      !known || (accepted && (known.status !== 'failed' || advances('failed', status)));
    // A message left failed by the definitive failure of another attempt may be settled by an acceptance.
    const replaceable =
      accepted && !ownsMessage && !!msg.providerMessageId && msg.deliveryStatus === 'failed';
    const [holder] = replaceable
      ? await tx
          .select({ status: attempts.status })
          .from(attempts)
          .where(
            and(
              eq(attempts.workspaceId, workspaceId),
              eq(attempts.channelId, msg.channelId),
              eq(attempts.providerMessageId, msg.providerMessageId!)
            )
          )
      : [];
    const holdsFailure = replaceable && (!holder || holder.status === 'failed');
    const settles = ownsMessage || ((!msg.providerMessageId || holdsFailure) && revivable && idle);
    // An acceptance with no id of its own, or replacing a failed attempt's id, corrects that failure.
    const takeover = (!msg.providerMessageId || holdsFailure) && accepted;
    const moves = (current: Message['deliveryStatus']) =>
      advances(current, status) || (takeover && current === 'failed');
    if (known) {
      if (advances(known.status as 'sent', status))
        await tx
          .update(attempts)
          .set({ status, updatedAt: new Date() })
          .where(eq(attempts.id, known.id));
    } else if (accepted) {
      await tx
        .insert(attempts)
        .values({
          workspaceId,
          channelId: msg.channelId,
          messageId: id,
          attempt: live ?? queued?.attempts ?? 0,
          providerMessageId,
          status,
        })
        .onConflictDoNothing();
    }
    const applies = settles && moves(msg.deliveryStatus);
    if (!applies && !accepted) return;
    // The webhook may have won the channel lock before the sender obtained its provider ID. An
    // echo of an earlier attempt is reconciled the same way, without touching the message state.
    const [echo] = await tx
      .delete(messages)
      .where(
        and(
          eq(messages.workspaceId, workspaceId),
          eq(messages.channelId, msg.channelId),
          eq(messages.conversationId, msg.conversationId),
          eq(messages.origin, 'native_echo'),
          eq(messages.providerMessageId, providerMessageId),
          eq(messages.providerPartIndex, 0)
        )
      )
      .returning({ seq: messages.seq });
    if (applies)
      await tx
        .update(messages)
        .set({
          deliveryStatus: status,
          providerErrorCode: status === 'failed' ? (errorCode ?? 'provider_rejected') : null,
          providerMessageId,
          // A confirmed provider status resolves "Delivery unconfirmed".
          sendAbandoned: accepted ? false : msg.sendAbandoned,
          version: msg.version + 1,
          replayExpiresAt: accepted ? (msg.replayExpiresAt ?? sql`now()+interval '30 days'`) : null,
        })
        .where(
          and(
            where,
            or(
              isNull(messages.deliveryStatus),
              inArray(
                messages.deliveryStatus,
                (['pending', 'sent', 'failed', 'delivered', 'read'] as const).filter(moves)
              )
            )
          )
        );
    // The retained template name survives acceptance clearing the request payload.
    const [latest] = echo
      ? await tx
          .select({
            message: messages,
            name: outbox.templateName,
          })
          .from(messages)
          .leftJoin(
            outbox,
            and(eq(outbox.workspaceId, workspaceId), eq(outbox.inboxMessageId, messages.id))
          )
          .where(
            and(
              eq(messages.workspaceId, workspaceId),
              eq(messages.conversationId, msg.conversationId),
              eq(messages.isPrivate, false)
            )
          )
          .orderBy(desc(messages.seq))
          .limit(1)
      : [];
    if (applies)
      await tx
        .update(outbox)
        .set(
          accepted
            ? {
                status: 'sent',
                lastErrorCode: null,
                providerMessageId,
                requestPayload: null,
                sentAt: sql`coalesce(sent_at,now())`,
              }
            : {
                status: 'failed',
                lastErrorCode: errorCode ?? 'provider_rejected',
              }
        )
        .where(and(eq(outbox.workspaceId, workspaceId), eq(outbox.inboxMessageId, id)));
    // The newest attempt failed definitively: an earlier accepted attempt is the truth, whatever
    // order the receipts arrived in. The ledger already holds it, so nothing is sent again.
    if (applies && !accepted) {
      const prior = await acceptedAttempt(workspaceId, tx, id);
      if (prior && prior.providerMessageId !== providerMessageId)
        await delivery(
          workspaceId,
          tx,
          id,
          prior.status as 'sent' | 'delivered' | 'read',
          prior.providerMessageId,
          undefined,
          prior.attempt
        );
    }
    const confirmed =
      applies && accepted && ['pending', 'failed'].includes(msg.deliveryStatus ?? '');
    if (!confirmed && !echo) return;
    const row = await lockThread(workspaceId, tx, msg.conversationId);
    const fields =
      echo && latest && latest.message.seq < echo.seq
        ? await previewFields(workspaceId, tx, row, latest.message, latest.name ?? undefined)
        : undefined;
    if (echo && row.lastHumanReplySeq === echo.seq) {
      const [previous] = await tx
        .select({ seq: messages.seq })
        .from(messages)
        .where(
          and(
            eq(messages.workspaceId, workspaceId),
            eq(messages.conversationId, msg.conversationId),
            sql`((${messages.origin}='native_echo' and ${messages.providerCreatedAt} >= coalesce(${row.lastIncomingAt?.toISOString() ?? null}::timestamptz,'-infinity')) or (${messages.origin}='seller' and ${messages.deliveryStatus} in ('sent','delivered','read')))`
          )
        )
        .orderBy(desc(messages.seq))
        .limit(1);
      row.lastHumanReplySeq = previous?.seq ?? 0n;
    }
    if (confirmed && msg.seq > row.lastHumanReplySeq) row.lastHumanReplySeq = msg.seq;
    if (confirmed && row.status === 'resolved') row.status = 'open';
    await tx
      .update(threads)
      .set({
        status: row.status,
        lastHumanReplySeq: row.lastHumanReplySeq,
        ...fields,
        ...actionState(row),
        version: row.version + 1,
      })
      .where(and(eq(threads.workspaceId, workspaceId), eq(threads.id, row.id)));
  });
}
