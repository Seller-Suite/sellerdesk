import {
  type ConnectFailureReason,
  type WhatsappConnectCompleteInput,
  type WhatsappConnectCompleteResult,
  type WhatsappConnectStartInput,
  type WhatsappConnectStartResult,
} from '@repo/contracts';
import { inboxChannels } from '@repo/database';
import { and, eq, sql } from 'drizzle-orm';

import {
  authorizeActor,
  consumeAttempt,
  disconnectChannelRow,
  findAttemptForActor,
  findWhatsappChannel,
  finishAttempt,
  hasUnresolvedAttempt,
  insertAttempt,
  isAttemptOwned,
  lockWhatsappChannel,
  recordAttemptChannel,
  supersedeOpenAttempts,
  type ConnectAttemptRow,
} from './attempts';
import { CHANNEL_NAME_MAX_LENGTH, FALLBACK_CHANNEL_NAME, NOT_READY_REASONS } from './constants';
import {
  ChannelNotFoundError,
  ConnectAttemptInvalidError,
  ConnectForbiddenError,
  ConnectStaleError,
  ConnectUnresolvedError,
  GatewayError,
} from './errors';
import { evaluateReadiness } from './readiness';
import { createConnectTicket, hashConnectTicket } from './ticket';
import type { ConnectUrlBuilder } from './urls';
import type { DiscoveredNumber, WhatsAppConnectDependencies } from './types';

type Dependencies = WhatsAppConnectDependencies & { urls: ConnectUrlBuilder };
type Outcome = {
  status: 'completed' | 'failed' | 'unknown';
  failureReason: ConnectFailureReason | null;
};
type Actor = { workspaceId: string; memberId: string; actorUserId: string };

/** Starts an attempt for the signed-in member and returns the setup link, whose fragment holds the only copy of the ticket. */
export async function startWhatsAppConnect(
  { db, urls }: Dependencies,
  { workspaceId, memberId, actorUserId, input }: Actor & { input: WhatsappConnectStartInput }
): Promise<WhatsappConnectStartResult> {
  const ticket = createConnectTicket();
  const attempt = await db.transaction(async (tx) => {
    // One start per workspace at a time, so the unresolved check and the insert cannot interleave.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`whatsapp-connect:${workspaceId}`}, 0))`
    );
    if (!(await authorizeActor(tx, { workspaceId, memberId, actorUserId, lock: true }))) {
      throw new ConnectForbiddenError();
    }
    if (
      input.reconnectChannelId &&
      !(await findWhatsappChannel(tx, workspaceId, input.reconnectChannelId))
    ) {
      throw new ChannelNotFoundError();
    }
    // Supersede first: an open ticket consumed meanwhile then shows up as unresolved below, or can no longer be consumed.
    await supersedeOpenAttempts(tx, { workspaceId });
    if (await hasUnresolvedAttempt(tx, workspaceId)) throw new ConnectUnresolvedError();
    return insertAttempt(tx, {
      workspaceId,
      memberId,
      actorUserId,
      reconnectChannelId: input.reconnectChannelId ?? null,
      ticketHash: hashConnectTicket(ticket),
      returnTarget: input.returnTarget,
    });
  });
  return {
    attemptId: attempt.id,
    setupUrl: urls.setupUrl(ticket, workspaceId),
    expiresAt: attempt.expiresAt.toISOString(),
  };
}

/** Reads one attempt for the member and user who started it, from one locked snapshot that also proves they are still authorized; anything else is not found. */
export async function readConnectAttempt(
  { db }: Dependencies,
  scope: Actor & { attemptId: string }
) {
  const row = await findAttemptForActor(db, scope);
  if (!row) throw new Error('not_found');
  return {
    ...row,
    expiresAt: row.expiresAt.toISOString(),
    failureReason: row.failureReason as ConnectFailureReason | null,
  };
}

/** Picks a display name that satisfies the channel name limits. */
function channelName(number: DiscoveredNumber) {
  const name = (number.verifiedName ?? number.displayPhoneNumber ?? '').trim();
  return (name || FALLBACK_CHANNEL_NAME).slice(0, CHANNEL_NAME_MAX_LENGTH);
}

/** Maps an error from the code exchange or number lookup: only a definitive refusal is `failed`, anything ambiguous is `unknown`. */
function outcomeBeforeSubscribe(error: unknown): Outcome {
  if (error instanceof GatewayError && error.kind !== 'timeout') {
    return { status: 'failed', failureReason: 'provider_rejected' };
  }
  return { status: 'unknown', failureReason: unknownReason(error) };
}

/** Names why an outcome is unknown: a timeout, or any other failure that could have happened after the provider acted. */
function unknownReason(error: unknown): ConnectFailureReason {
  return error instanceof GatewayError && error.kind === 'timeout'
    ? 'provider_timeout'
    : 'provider_unconfirmed';
}

/**
 * Consumes the ticket once, then exchanges the code once, never retried. The channel is `connected` only after the
 * subscription read-back and health check pass, inside one transaction that re-checks the original actor, the
 * attempt's ownership and the channel generation; every other outcome is recorded on the attempt.
 */
export async function completeWhatsAppConnect(
  deps: Dependencies,
  { workspaceId, input }: { workspaceId: string; input: WhatsappConnectCompleteInput }
): Promise<WhatsappConnectCompleteResult> {
  const { db, gateway, credentials, urls } = deps;
  const attempt = await consumeAttempt(db, {
    workspaceId,
    ticketHash: hashConnectTicket(input.ticket),
  });
  if (!attempt) throw new ConnectAttemptInvalidError();
  // The row was consumed only because it carries the starting user; the member and user stay bound together.
  const actor: Actor = {
    workspaceId,
    memberId: attempt.memberId,
    actorUserId: attempt.actorUserId!,
  };
  let subscribeStarted = false;
  let created: { id: string; isNew: boolean; version: number } | null = null;

  /** Builds the page response from the attempt's own workspace and return target. */
  function buildResult(row: ConnectAttemptRow, outcome: Outcome): WhatsappConnectCompleteResult {
    return {
      attemptId: row.id,
      status: outcome.status,
      failureReason: outcome.failureReason,
      returnUrl: urls.returnUrl(row.returnTarget, row.id, row.workspaceId),
    };
  }
  /** Records the outcome and builds the response; if someone else already resolved the attempt, nothing is claimed. */
  async function finish(outcome: Outcome, resultChannelId: string | null = null) {
    if (!(await finishAttempt(db, attempt!, { ...outcome, resultChannelId }))) {
      throw new ConnectAttemptInvalidError();
    }
    return buildResult(attempt!, outcome);
  }
  /** Gives up an attempt this call still owns; a channel it created is disconnected in the same transaction. */
  async function abandon(reason: 'forbidden' | 'superseded') {
    return db.transaction(async (tx) => {
      if (created?.isNew) await lockWhatsappChannel(tx, workspaceId, created.id);
      const owned = await finishAttempt(tx, attempt!, {
        status: 'failed',
        failureReason: reason,
        resultChannelId: null,
      });
      if (!owned) return false;
      if (created?.isNew) await disconnectChannelRow(tx, workspaceId, created.id);
      return true;
    });
  }
  /**
   * Once the subscription call began, the provider may have changed whatever happens next locally, so a refused or
   * stale completion ends unknown and keeps the created channel and its credentials; nothing is released or
   * claimed absent. Returns null before that point, and throws when the attempt was already resolved elsewhere.
   */
  async function finishUnknownAfterSubscribe() {
    if (!subscribeStarted) return null;
    return finish(
      { status: 'unknown', failureReason: 'provider_unconfirmed' },
      created?.isNew ? created.id : null
    );
  }
  /** Marks a channel this attempt created as not usable; it applies only while the channel generation is unchanged. */
  async function holdChannel(reason: string, status: 'connecting' | 'error') {
    if (!created?.isNew) return;
    await db
      .update(inboxChannels)
      .set({ status, statusReason: reason, updatedAt: new Date(), version: sql`version+1` })
      .where(
        and(
          eq(inboxChannels.workspaceId, workspaceId),
          eq(inboxChannels.id, created.id),
          eq(inboxChannels.version, created.version)
        )
      );
  }

  try {
    // Before any provider call the starting user must still be the member, active, in an active workspace, with the permission.
    const pre = await db.transaction(async (tx) => {
      if (!(await authorizeActor(tx, { ...actor, lock: true })))
        return { kind: 'forbidden' } as const;
      if (!attempt.reconnectChannelId) return { kind: 'new' } as const;
      const target = await lockWhatsappChannel(tx, workspaceId, attempt.reconnectChannelId);
      return target
        ? ({ kind: 'reconnect', version: target.version } as const)
        : ({ kind: 'stale' } as const);
    });
    if (pre.kind === 'forbidden')
      return await finish({ status: 'failed', failureReason: 'forbidden' });
    if (pre.kind === 'stale')
      return await finish({ status: 'failed', failureReason: 'superseded' });

    let token: Awaited<ReturnType<typeof gateway.exchangeCode>>;
    let number: DiscoveredNumber | null;
    try {
      token = await gateway.exchangeCode({ attemptId: attempt.id, code: input.code });
      number = await gateway.discoverNumber({
        accessToken: token.accessToken,
        wabaId: input.wabaId,
        phoneNumberId: input.phoneNumberId,
      });
    } catch (error) {
      return await finish(outcomeBeforeSubscribe(error));
    }
    if (!number || number.phoneNumberId !== input.phoneNumberId || number.wabaId !== input.wabaId) {
      return await finish({ status: 'failed', failureReason: 'provider_rejected' });
    }

    // New channels exist as `connecting`, with credentials, before the app subscribes (03 §B9 step 7).
    const prepared = await db.transaction(async (tx) => {
      if (!(await authorizeActor(tx, { ...actor, lock: true }))) throw new ConnectForbiddenError();
      if (pre.kind === 'reconnect') {
        const existing = await lockWhatsappChannel(tx, workspaceId, attempt.reconnectChannelId!);
        if (!existing || existing.version !== pre.version || !(await isAttemptOwned(tx, attempt))) {
          throw new ConnectStaleError();
        }
        return existing.providerIdentityRef === number.phoneNumberId
          ? ({ kind: 'ready', id: existing.id, isNew: false, version: existing.version } as const)
          : ({ kind: 'wrong_account' } as const);
      }
      const [row] = await tx
        .insert(inboxChannels)
        .values({
          workspaceId,
          type: 'whatsapp',
          providerIdentityRef: number.phoneNumberId,
          wabaId: number.wabaId,
          isCoexistence: number.isCoexistence,
          displayName: channelName(number),
          handle: number.displayPhoneNumber,
          status: 'connecting',
        })
        .onConflictDoNothing({ target: [inboxChannels.type, inboxChannels.providerIdentityRef] })
        .returning({ id: inboxChannels.id, version: inboxChannels.version });
      if (!row) return { kind: 'identity_in_use' } as const;
      // The attempt must still own the call before the channel and its credentials may exist.
      if (!(await recordAttemptChannel(tx, attempt, row.id))) throw new ConnectStaleError();
      await credentials.write(tx, {
        workspaceId,
        channelId: row.id,
        accessToken: token.accessToken,
        tokenExpiresAt: token.tokenExpiresAt,
      });
      return { kind: 'ready', id: row.id, isNew: true, version: row.version } as const;
    });
    if (prepared.kind === 'wrong_account') {
      return await finish({ status: 'failed', failureReason: 'wrong_account' });
    }
    if (prepared.kind === 'identity_in_use') {
      return await finish({ status: 'failed', failureReason: 'provider_rejected' });
    }
    created = prepared;
    const channel = prepared;

    let verdict: ReturnType<typeof evaluateReadiness>;
    let health: Awaited<ReturnType<typeof gateway.readHealth>>;
    // From here on any provider exception may follow a subscription that already happened, so it is never a definitive failure.
    subscribeStarted = true;
    try {
      await gateway.subscribeApp({
        accessToken: token.accessToken,
        wabaId: number.wabaId,
        isCoexistence: number.isCoexistence,
      });
      const subscribedFields = await gateway.readSubscriptions({
        accessToken: token.accessToken,
        wabaId: number.wabaId,
      });
      health = await gateway.readHealth({
        accessToken: token.accessToken,
        phoneNumberId: number.phoneNumberId,
      });
      verdict = evaluateReadiness({
        isCoexistence: number.isCoexistence,
        subscribedFields,
        health,
      });
    } catch (error) {
      await holdChannel(NOT_READY_REASONS.providerTimeout, 'connecting');
      return await finish(
        { status: 'unknown', failureReason: unknownReason(error) },
        channel.isNew ? channel.id : null
      );
    }
    if (!verdict.ready) {
      // The app was already subscribed, so a not-ready reading is not proof that nothing changed: the outcome stays unknown.
      await holdChannel(verdict.reason, 'error');
      return await finish(
        { status: 'unknown', failureReason: 'not_ready' },
        channel.isNew ? channel.id : null
      );
    }

    // Everything is checked before anything is written; any failed check throws and rolls the whole transaction back.
    const outcome: Outcome = { status: 'completed', failureReason: null };
    await db.transaction(async (tx) => {
      const current = await lockWhatsappChannel(tx, workspaceId, channel.id);
      if (!current || current.version !== channel.version) throw new ConnectStaleError();
      if (!(await finishAttempt(tx, attempt, { ...outcome, resultChannelId: channel.id }))) {
        throw new ConnectStaleError();
      }
      if (!(await authorizeActor(tx, { ...actor, lock: true }))) throw new ConnectForbiddenError();
      if (!channel.isNew) {
        await credentials.write(tx, {
          workspaceId,
          channelId: channel.id,
          accessToken: token.accessToken,
          tokenExpiresAt: token.tokenExpiresAt,
        });
      }
      await tx
        .update(inboxChannels)
        .set({
          status: 'connected',
          statusReason: null,
          wabaId: number.wabaId,
          isCoexistence: number.isCoexistence,
          qualityRating: health.qualityRating,
          connectedAt: sql`now()`,
          lastHealthAt: sql`now()`,
          updatedAt: sql`now()`,
          version: sql`version+1`,
        })
        .where(and(eq(inboxChannels.workspaceId, workspaceId), eq(inboxChannels.id, channel.id)));
    });
    return buildResult(attempt, outcome);
  } catch (error) {
    if (error instanceof ConnectAttemptInvalidError) throw error;
    if (error instanceof ConnectForbiddenError || error instanceof ConnectStaleError) {
      const unresolved = await finishUnknownAfterSubscribe();
      if (unresolved) return unresolved;
      // Before the app was subscribed nothing changed at the provider, so the attempt can be given up cleanly.
      const reason = error instanceof ConnectForbiddenError ? 'forbidden' : 'superseded';
      if (!(await abandon(reason).catch(() => false))) throw new ConnectAttemptInvalidError();
      return buildResult(attempt, { status: 'failed', failureReason: reason });
    }
    // Unexpected failure: unknown once the app may have been subscribed, so a new attempt waits for reconciliation.
    const outcome: Outcome = subscribeStarted
      ? { status: 'unknown', failureReason: 'provider_unconfirmed' }
      : { status: 'failed', failureReason: 'provider_rejected' };
    await finishAttempt(db, attempt, {
      ...outcome,
      resultChannelId: subscribeStarted && created?.isNew ? created.id : null,
    }).catch(() => false);
    throw error;
  }
}
