import type { SendFailureCode } from '@repo/contracts';
import {
  inboxChannelCredentials as credentials,
  inboxContacts as contacts,
  inboxConversations as threads,
  inboxMessages as messages,
  inboxOutbox as outbox,
  whatsappTemplates as templates,
  type Database,
} from '@repo/database';
import { and, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import type { SecretBox, SecretContext } from '../../../secrets';
import {
  templateComponents,
  type WhatsappSender,
  type WhatsappSendInput,
} from '../../integrations/metaNative/whatsapp/whatsappSendMessage';
import {
  ABANDONED_REPLAY_DAYS,
  BUDGET_BACKOFF_SECONDS,
  OUTBOX_LEASE_SECONDS,
  OUTBOX_SWEEP_BATCH,
  OUTBOX_SWEEP_INTERVAL_MS,
} from '../constants';
import { delivery } from '../messages';
import { acceptedAttempt, lockChannel } from '../repository';
import type { StoredPayload, Transaction } from '../types';
import { replyWindow, validTemplateParams } from '../utils';

export type OutboxSenderDependencies = {
  db: Database;
  secrets: Pick<SecretBox, 'decrypt'>;
  provider: WhatsappSender;
  leaseSeconds?: number;
};
type Row = typeof outbox.$inferSelect;
type Outcome =
  | { kind: 'sent'; providerMessageId: string }
  | { kind: 'failed'; code: SendFailureCode }
  | { kind: 'deferred' }
  | { kind: 'ambiguous' };

// Bind a stored token to its exact table, column and row so it cannot be moved between channels.
export function credentialContext(workspaceId: string, rowId: string): SecretContext {
  return {
    workspaceId,
    table: 'inbox_channel_credentials',
    column: 'access_token_enc',
    rowId,
  };
}

// Claim one pending send with SKIP LOCKED; the attempt number fences every later transition.
export function claimOutbox(db: Database, leaseSeconds = OUTBOX_LEASE_SECONDS) {
  return db.transaction(async (tx) => {
    const [candidate] = await tx
      .select({ id: outbox.id })
      .from(outbox)
      .where(
        and(
          eq(outbox.status, 'pending'),
          inArray(outbox.kind, ['text', 'template']),
          // A pending row carries a deferral deadline in locked_until after a local budget refusal.
          or(isNull(outbox.lockedUntil), lte(outbox.lockedUntil, sql`now()`))
        )
      )
      .orderBy(outbox.createdAt, outbox.id)
      .limit(1)
      .for('update', { skipLocked: true });
    if (!candidate) return;
    const [row] = await tx
      .update(outbox)
      .set({
        status: 'sending',
        attempts: sql`${outbox.attempts}+1`,
        lockedUntil: sql`now()+${leaseSeconds}*interval '1 second'`,
        updatedAt: new Date(),
      })
      .where(eq(outbox.id, candidate.id))
      .returning();
    return row;
  });
}

// Accept a transition only from the live attempt that claimed the row.
function owns(row: Row) {
  return and(
    eq(outbox.workspaceId, row.workspaceId),
    eq(outbox.id, row.id),
    eq(outbox.status, 'sending'),
    eq(outbox.attempts, row.attempts),
    sql`${outbox.lockedUntil}>clock_timestamp()`
  );
}

// Lock the channel, then the message, in the same order as webhooks, retries and the sweep.
async function channelOf(tx: Transaction, row: Pick<Row, 'workspaceId' | 'inboxMessageId'>) {
  const [owner] = await tx
    .select({ channelId: messages.channelId })
    .from(messages)
    .where(and(eq(messages.workspaceId, row.workspaceId), eq(messages.id, row.inboxMessageId)));
  if (!owner) throw new Error('not_found');
  const channel = await lockChannel(row.workspaceId, tx, owner.channelId);
  await tx
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.workspaceId, row.workspaceId), eq(messages.id, row.inboxMessageId)))
    .for('update');
  return channel;
}

// Settle on an earlier attempt the provider already accepted, when one exists.
async function adoptAccepted(tx: Transaction, row: Pick<Row, 'workspaceId' | 'inboxMessageId'>) {
  const prior = await acceptedAttempt(row.workspaceId, tx, row.inboxMessageId);
  if (!prior) return false;
  await delivery(
    row.workspaceId,
    tx,
    row.inboxMessageId,
    prior.status as 'sent' | 'delivered' | 'read',
    prior.providerMessageId,
    undefined,
    prior.attempt
  );
  return true;
}

// Record a refusal that happened without any provider request, keeping the payload for explicit retry.
// The fenced outbox update goes first; if the lease is gone nothing else is touched.
async function failLocally(tx: Transaction, row: Row, code: SendFailureCode) {
  const owned = await tx
    .update(outbox)
    .set({ status: 'failed', lastErrorCode: code, lockedUntil: null, updatedAt: new Date() })
    .where(owns(row))
    .returning({ id: outbox.id });
  if (!owned.length) return false;
  // An earlier attempt the provider accepted beats a failure of this one; nothing is resent.
  if (await adoptAccepted(tx, row)) return false;
  await tx
    .update(messages)
    .set({
      deliveryStatus: 'failed',
      providerErrorCode: code,
      replayExpiresAt: null,
      version: sql`${messages.version}+1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(messages.workspaceId, row.workspaceId),
        eq(messages.id, row.inboxMessageId),
        eq(messages.deliveryStatus, 'pending')
      )
    );
  return true;
}

// Recheck every gate under the channel lock and resolve the token; no network call happens here.
async function prepare(deps: OutboxSenderDependencies, row: Row) {
  return deps.db.transaction(
    async (tx): Promise<{ request?: WhatsappSendInput; failure?: SendFailureCode } | undefined> => {
      const { workspaceId, inboxMessageId } = row;
      const channel = await channelOf(tx, row);
      const [live] = await tx.select({ id: outbox.id }).from(outbox).where(owns(row)).for('update');
      if (!live) return;
      const fail = async (code: SendFailureCode) => {
        return (await failLocally(tx, row, code)) ? { failure: code } : undefined;
      };
      // An earlier attempt the provider already accepted means this send must not go out again.
      if (await acceptedAttempt(workspaceId, tx, inboxMessageId)) return fail('unknown_outcome');
      const [context] = await tx
        .select({
          lastIncomingAt: threads.lastIncomingAt,
          identityRef: contacts.identityRef,
          phone: contacts.phoneE164,
          hold: contacts.identityReviewPending,
        })
        .from(messages)
        .innerJoin(
          threads,
          and(
            eq(threads.workspaceId, messages.workspaceId),
            eq(threads.id, messages.conversationId)
          )
        )
        .innerJoin(
          contacts,
          and(eq(contacts.workspaceId, threads.workspaceId), eq(contacts.id, threads.contactId))
        )
        .where(and(eq(messages.workspaceId, workspaceId), eq(messages.id, inboxMessageId)));
      if (channel.status !== 'connected') return fail('channel_disconnected');
      if (channel.type !== 'whatsapp') return fail('validation_failed');
      const stored = row.requestPayload as StoredPayload | null;
      if (!context?.phone || context.phone !== '+' + context.identityRef || context.hold || !stored)
        return fail('validation_failed');
      let payload: WhatsappSendInput['payload'];
      if (row.kind === 'template') {
        if (stored.name !== row.templateName || stored.language !== row.templateLanguage)
          return fail('validation_failed');
        const [approved] = await tx
          .select({ components: templates.components })
          .from(templates)
          .where(
            and(
              eq(templates.workspaceId, workspaceId),
              eq(templates.channelId, channel.id),
              eq(templates.name, stored.name ?? ''),
              eq(templates.language, stored.language ?? ''),
              eq(templates.status, 'APPROVED')
            )
          );
        if (!approved) return fail('template_not_approved');
        if (!validTemplateParams(approved.components, stored.params ?? []))
          return fail('validation_failed');
        payload = {
          kind: 'template',
          name: stored.name!,
          language: stored.language!,
          components: templateComponents(approved.components, stored.params ?? []),
        };
      } else {
        if (replyWindow(context.lastIncomingAt, new Date()).status === 'expired')
          return fail('window_expired');
        payload = { kind: 'text', content: stored.content ?? '' };
      }
      const [credential] = await tx
        .select({ id: credentials.id, token: credentials.accessTokenEnc })
        .from(credentials)
        .where(
          and(eq(credentials.workspaceId, workspaceId), eq(credentials.channelId, channel.id))
        );
      if (!credential) return fail('channel_disconnected');
      let token: string;
      try {
        token = deps.secrets.decrypt(
          credential.token,
          credentialContext(workspaceId, credential.id)
        );
      } catch {
        return fail('channel_disconnected');
      }
      return {
        request: {
          workspaceId,
          channelId: channel.id,
          phoneNumberId: channel.providerIdentityRef,
          token,
          to: context.identityRef,
          payload,
        },
      };
    }
  );
}

// Revalidate the current recipient and live claim after preparation, immediately before dispatch.
async function revalidateDispatch(db: Database, row: Row, request: WhatsappSendInput) {
  return db.transaction(async (tx) => {
    const channel = await channelOf(tx, row);
    const [live] = await tx.select({ id: outbox.id }).from(outbox).where(owns(row)).for('update');
    if (!live) return { allowed: false, failure: undefined } as const;
    if (await acceptedAttempt(row.workspaceId, tx, row.inboxMessageId)) {
      await failLocally(tx, row, 'unknown_outcome');
      return { allowed: false, failure: undefined } as const;
    }
    const [identity] = await tx
      .select({
        identityRef: contacts.identityRef,
        phone: contacts.phoneE164,
        hold: contacts.identityReviewPending,
      })
      .from(messages)
      .innerJoin(
        threads,
        and(eq(threads.workspaceId, messages.workspaceId), eq(threads.id, messages.conversationId))
      )
      .innerJoin(
        contacts,
        and(eq(contacts.workspaceId, threads.workspaceId), eq(contacts.id, threads.contactId))
      )
      .where(and(eq(messages.workspaceId, row.workspaceId), eq(messages.id, row.inboxMessageId)));
    const code: SendFailureCode | undefined =
      channel.status !== 'connected' ||
      channel.id !== request.channelId ||
      channel.providerIdentityRef !== request.phoneNumberId
        ? 'channel_disconnected'
        : channel.type !== 'whatsapp' ||
            !identity ||
            identity.hold ||
            identity.identityRef !== request.to ||
            identity.phone !== '+' + request.to
          ? 'validation_failed'
          : undefined;
    if (code)
      return {
        allowed: false,
        failure: (await failLocally(tx, row, code)) ? code : undefined,
      } as const;
    // The lease can expire while reading identity or earlier acceptance despite the row lock.
    const [stillLive] = await tx
      .select({ id: outbox.id })
      .from(outbox)
      .where(owns(row))
      .for('update');
    if (!stillLive) return { allowed: false, failure: undefined } as const;
    return { allowed: true } as const;
  });
}

// Emit fixed metric names and closed failure codes only; never log a request or provider exception.
function logFailure(code: SendFailureCode | undefined) {
  if (code) console.info('inbox.send.failed', { code });
}

// Split local budget deferral from provider refusals; anything unclassified is ambiguous.
export function classify(error: unknown): Outcome {
  const failure = (typeof error === 'object' && error ? error : {}) as {
    type?: unknown;
    safeMessage?: unknown;
  };
  // The budget gate refuses before any request is written, so nothing reached Meta.
  if (failure.type === 'budget') return { kind: 'deferred' };
  switch (failure.safeMessage) {
    case 'rate_limited':
    case 'channel_disconnected':
    case 'provider_rejected':
    case 'validation_failed':
      return { kind: 'failed', code: failure.safeMessage };
    default:
      return { kind: 'ambiguous' };
  }
}

// Write the result under the same lock order as webhooks, fenced by the claiming attempt.
async function settle(
  db: Database,
  row: Row,
  outcome: Extract<Outcome, { kind: 'sent' | 'failed' | 'deferred' }>
) {
  return db.transaction(async (tx) => {
    await channelOf(tx, row);
    if (outcome.kind === 'sent') {
      // A call that completed is always recorded, even if the sweep abandoned this attempt or a
      // retry was queued meanwhile; delivery() ties the id to this attempt and decides what it settles.
      await delivery(
        row.workspaceId,
        tx,
        row.inboxMessageId,
        'sent',
        outcome.providerMessageId,
        undefined,
        row.attempts
      );
      return;
    }
    const [live] = await tx.select({ id: outbox.id }).from(outbox).where(owns(row)).for('update');
    if (!live) return;
    if (outcome.kind === 'failed')
      return (await failLocally(tx, row, outcome.code)) ? outcome.code : undefined;
    const delay = BUDGET_BACKOFF_SECONDS[Math.min(row.attempts, BUDGET_BACKOFF_SECONDS.length) - 1];
    const deferred = await tx
      .update(outbox)
      .set({
        status: 'pending',
        lockedUntil: sql`now()+${delay}*interval '1 second'`,
        updatedAt: new Date(),
      })
      .where(owns(row))
      .returning({ id: outbox.id });
    // A budget refusal sent nothing, but an earlier attempt may already have been accepted; settle
    // on it now so the next tick cannot send a duplicate. Otherwise the normal backoff stands.
    if (deferred.length) await adoptAccepted(tx, row);
    return undefined;
  });
}

// Process one claimed send. An ambiguous outcome is left to lease expiry and is never resent.
export async function sendOne(deps: OutboxSenderDependencies) {
  const row = await claimOutbox(deps.db, deps.leaseSeconds);
  if (!row) return false;
  const prepared = await prepare(deps, row);
  logFailure(prepared?.failure);
  if (!prepared?.request) return true;
  const request = prepared.request;
  const dispatch = await revalidateDispatch(deps.db, row, request);
  if (!dispatch.allowed) {
    logFailure(dispatch.failure);
    return true;
  }
  // No database lock is held across the external call. A change after this recheck can still race.
  const age = (Date.now() - row.createdAt.getTime()) / 1000;
  if (Number.isFinite(age)) console.info('inbox.outbox.pending_age_s', { value: Math.max(0, age) });
  console.info('inbox.send.attempted');
  let outcome: Outcome;
  try {
    outcome = {
      kind: 'sent',
      providerMessageId: (await deps.provider(request)).providerMessageId,
    };
  } catch (error) {
    outcome = classify(error);
  }
  if (outcome.kind === 'ambiguous') return true;
  try {
    logFailure(await settle(deps.db, row, outcome));
  } catch (error) {
    // Recording a completed send gets one more try; otherwise the lease expiry abandons it.
    if (outcome.kind !== 'sent') throw error;
    await settle(deps.db, row, outcome);
  }
  return true;
}

// Move expired leases to abandoned together with the message flag, never back to pending.
export async function abandonStale(db: Database) {
  const stale = await db
    .select({
      id: outbox.id,
      workspaceId: outbox.workspaceId,
      inboxMessageId: outbox.inboxMessageId,
    })
    .from(outbox)
    .where(and(eq(outbox.status, 'sending'), lte(outbox.lockedUntil, sql`now()`)))
    .orderBy(outbox.lockedUntil)
    .limit(OUTBOX_SWEEP_BATCH);
  let abandoned = 0;
  for (const row of stale) {
    abandoned += await db.transaction(async (tx) => {
      await channelOf(tx, row);
      const changed = await tx
        .update(outbox)
        .set({
          status: 'abandoned',
          lastErrorCode: 'unknown_outcome',
          requestPayload: null,
          lockedUntil: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(outbox.workspaceId, row.workspaceId),
            eq(outbox.id, row.id),
            eq(outbox.status, 'sending'),
            lte(outbox.lockedUntil, sql`now()`)
          )
        )
        .returning({ id: outbox.id });
      if (!changed.length) return 0;
      await tx
        .update(messages)
        .set({
          sendAbandoned: true,
          replayExpiresAt: sql`now()+${ABANDONED_REPLAY_DAYS}*interval '1 day'`,
          version: sql`${messages.version}+1`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(messages.workspaceId, row.workspaceId),
            eq(messages.id, row.inboxMessageId),
            eq(messages.deliveryStatus, 'pending')
          )
        );
      // The abandoned attempt may have been accepted too, so delivery() keeps an earlier acceptance
      // on the ledger without clearing this warning; only the newest attempt's receipt does.
      await adoptAccepted(tx, row);
      return 1;
    });
  }
  return abandoned;
}

// Poll serially, sweep stale leases on a timer and let shutdown await in-flight work.
export function startOutboxSender(deps: OutboxSenderDependencies) {
  let stopped = false;
  let lastSweep = 0;
  const running = (async () => {
    while (!stopped) {
      const busy = await sendOne(deps).catch(() => {
        console.warn('inbox.outbox.send_failed');
        return false;
      });
      if (Date.now() - lastSweep >= OUTBOX_SWEEP_INTERVAL_MS) {
        lastSweep = Date.now();
        await abandonStale(deps.db).catch(() => console.warn('inbox.outbox.sweep_failed'));
      }
      if (!busy) await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  })();
  return () => {
    stopped = true;
    return running;
  };
}
