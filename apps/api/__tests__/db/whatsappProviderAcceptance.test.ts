import { randomUUID } from 'node:crypto';

import { API_ERROR_CODES, WorkspaceRole } from '@repo/contracts';
import {
  inboxChannelCredentials,
  inboxChannels,
  inboxConnectAttempts,
  inboxConversations,
  inboxMessages,
  inboxOutbox,
  inboxWebhookEvents as receipts,
  workspaceMembers,
} from '@repo/database';
import { and, eq } from 'drizzle-orm';

// Test-only reach into the client package's source, as the other acceptance tests do (see the harness).
import { listInboxChannelRoster } from '../../../../packages/api-client/src/inboxChannelRoster';
import { getReceiptHealth } from '../../../../packages/api-client/src/receiptHealth';
import { ApiError } from '../../../../packages/api-client/src/errors';
import {
  completeWhatsAppConnect,
  connectAttemptRefetchInterval,
  disconnectWhatsAppChannel,
  getConnectAttempt,
  pollConnectAttempt,
  startWhatsAppConnect,
} from '../../../../packages/api-client/src/whatsappConnect';
import { drainOne } from '../../src/modules/inbox/loops/webhookDrain';
import { abandonStale, sendOne } from '../../src/modules/inbox/loops/outboxSender';
import { createSyntheticWhatsAppGateway } from '../../src/modules/integrations/metaNative/whatsapp/connect';
import type { WhatsappSendInput } from '../../src/modules/integrations/metaNative/whatsapp/whatsappSendMessage';
import {
  ACCEPTANCE_BASE_URL,
  createAcceptanceWorld,
  type AcceptanceActor,
} from '../utils/whatsappAcceptanceHarness';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';
import { envelope, MESSAGE, signed } from '../utils/webhookFixtures';
import {
  addMember,
  connectTenant,
  syntheticMetaId,
  ticketFromSetupUrl,
  USER_HEADER,
} from '../utils/whatsappConnectFixtures';

const CUSTOMER_PHONE = '919999999999';
const REJECTED = { type: 'graph', httpStatus: 400, safeMessage: 'provider_rejected' };
const AMBIGUOUS = { type: 'graph', httpStatus: 0, safeMessage: 'unknown_outcome' };

describe('WhatsApp complete synthetic acceptance over real Postgres: connect, reply, receipts, retry', () => {
  let test: TestDatabase;
  let fetchSpy: jest.SpyInstance;

  beforeAll(async () => {
    test = await createTestDatabase();
  });
  afterAll(async () => {
    await test?.dispose();
  });
  beforeEach(async () => {
    await test.truncateAll();
    // Fail closed: any real fetch throws at once, so an accidental network call can never leave the process.
    fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('Unexpected network call in a synthetic-only acceptance test');
    });
    for (const level of ['log', 'info', 'warn', 'error'] as const) {
      jest.spyOn(console, level).mockImplementation(() => undefined);
    }
  });
  afterEach(() => {
    // Nothing here may reach a network: the synthetic gateway, the fake sender and the in-process transport cannot.
    expect(fetchSpy).not.toHaveBeenCalled();
    jest.restoreAllMocks();
  });

  it('fails closed on any unexpected network call instead of reaching a provider', () => {
    expect(() => fetch('https://graph.facebook.com/never-called')).toThrow(
      'Unexpected network call'
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    // The guard proved itself; clear it so the after-each check still fails for any real call.
    fetchSpy.mockClear();
  });

  /** One tenant with an owner, a synthetic Meta, a fake provider send and the composed merged routes. */
  async function fixture({
    scenario = 'ok',
    providerSends = true,
  }: { scenario?: string; providerSends?: boolean } = {}) {
    const { db } = test;
    const tenant = await connectTenant(db, WorkspaceRole.OWNER);
    const owner: AcceptanceActor = {
      workspaceId: tenant.workspaceId,
      userId: tenant.userId,
      memberId: tenant.memberId,
    };
    const synthetic = createSyntheticWhatsAppGateway();
    const world = createAcceptanceWorld({ db, gateway: synthetic.gateway, providerSends });
    const provider = jest.fn<Promise<{ providerMessageId: string }>, [WhatsappSendInput]>(
      async () => ({ providerMessageId: `wamid.${randomUUID()}` })
    );
    const sender = { db, secrets: world.secrets, provider };
    const base = `/api/workspaces/${owner.workspaceId}/inbox`;
    const wabaId = syntheticMetaId();
    const phoneNumberId = syntheticMetaId();
    const session = world.clientFor(owner);
    // The setup page holds only the ticket: its client has no session at all.
    const ticketClient = world.clientFor(null);

    /** Runs the whole connect through the real client: start, open the setup link once, complete with only the ticket, poll to final. */
    async function connect(code = `synthetic-${scenario}`, reconnectChannelId?: string) {
      // The client keeps polling an `unknown` attempt, so a held completion is read once instead of polled.
      const pollToFinal = code === 'synthetic-ok' || code === 'synthetic-ok_standard';
      const start = await startWhatsAppConnect(
        session.connectOptions,
        owner.workspaceId,
        reconnectChannelId ? { returnTarget: 'web', reconnectChannelId } : { returnTarget: 'web' }
      );
      const result = await completeWhatsAppConnect(
        { baseUrl: ACCEPTANCE_BASE_URL, fetch: ticketClient.transport },
        owner.workspaceId,
        { ticket: ticketFromSetupUrl(start.setupUrl), code, wabaId, phoneNumberId }
      );
      const visit = new AbortController();
      const signedIn = new AbortController();
      const seen: string[] = [];
      const end = pollToFinal
        ? await pollConnectAttempt(session.connectOptions, owner.workspaceId, start.attemptId, {
            signal: visit.signal,
            authSignal: signedIn.signal,
            intervalMs: 1,
            onStatus: (status) => seen.push(status.status),
          })
        : null;
      const status = await getConnectAttempt(
        session.connectOptions,
        owner.workspaceId,
        start.attemptId
      );
      return { start, result, end, seen, status };
    }
    /** Posts one signed synthetic webhook for the connected number and drains exactly one receipt. */
    async function webhook(value: object) {
      const response = await world.app.request(
        '/webhooks/meta/whatsapp',
        signed(envelope(phoneNumberId, value))
      );
      expect(response.status).toBe(200);
      return drainOne(db);
    }
    /** Calls a session route as one member, the way the in-process transport would, with a JSON body. */
    function call(path: string, user: string | null, method: string, body?: unknown) {
      return world.app.request(base + path, {
        method,
        headers: {
          'content-type': 'application/json',
          ...(user ? { [USER_HEADER]: user } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    }
    /** Receives one signed customer message and returns the conversation it opened. */
    async function openConversation() {
      expect(await webhook({ messages: [MESSAGE] })).toBe(true);
      const [conversation] = await db
        .select()
        .from(inboxConversations)
        .where(eq(inboxConversations.workspaceId, owner.workspaceId));
      return conversation!;
    }
    /** Sends one reply as a member and reports the response and the client id it used. */
    async function reply(conversationId: string, user: string, text = 'Hello from the seller') {
      const clientMessageId = randomUUID();
      const response = await call(`/conversations/${conversationId}/messages`, user, 'POST', {
        clientMessageId,
        text,
      });
      return { response, clientMessageId };
    }
    /** The stored message and outbox row for one client id. */
    async function stored(clientMessageId: string) {
      const [message] = await db
        .select()
        .from(inboxMessages)
        .where(eq(inboxMessages.clientMessageId, clientMessageId));
      const [row] = await db
        .select()
        .from(inboxOutbox)
        .where(eq(inboxOutbox.clientMessageId, clientMessageId));
      return { message, row };
    }
    /** Makes every parked receipt due now, instead of waiting out the backoff. */
    const makeReceiptsDue = () => db.update(receipts).set({ nextAttemptAt: new Date(0) });
    /** The delivery state the seller's own timeline shows for one message. */
    async function timelineState(conversationId: string, messageId: string) {
      const response = await call(`/conversations/${conversationId}/timeline`, owner.userId, 'GET');
      expect(response.status).toBe(200);
      const { items } = (await response.json()) as {
        items: { kind: string; message?: { id: string; deliveryStatus: string | null } }[];
      };
      return items.find((item) => item.message?.id === messageId)?.message?.deliveryStatus;
    }
    return {
      db,
      owner,
      world,
      synthetic,
      provider,
      sender,
      session,
      ticketClient,
      base,
      wabaId,
      phoneNumberId,
      connect,
      webhook,
      call,
      openConversation,
      reply,
      stored,
      makeReceiptsDue,
      timelineState,
    };
  }

  it('takes a client-started connect through read, reply, provider acceptance, out-of-order receipts and explicit retry', async () => {
    const f = await fixture();
    const { db, owner, world, synthetic, provider, sender } = f;

    // Connect: the real client starts with the session, completes with the ticket alone, and polls to a final state.
    const { start, result, end, seen, status } = await f.connect();
    expect(result).toMatchObject({ status: 'completed', attemptId: start.attemptId });
    expect(end).toBe('final');
    expect(seen.at(-1)).toBe('completed');
    expect(status.resultChannelId).not.toBeNull();
    expect(f.ticketClient.requests).toEqual([
      {
        method: 'POST',
        path: `/api/workspaces/${owner.workspaceId}/inbox/channels/whatsapp/complete`,
        cookie: null,
        credentials: 'omit',
      },
    ]);
    expect(synthetic.calls.map(({ step }) => step)).toEqual([
      'exchangeCode',
      'discoverNumber',
      'subscribeApp',
      'readSubscriptions',
      'readHealth',
    ]);
    const channelId = status.resultChannelId!;
    const [channel] = await db.select().from(inboxChannels).where(eq(inboxChannels.id, channelId));
    expect(channel).toMatchObject({
      status: 'connected',
      providerIdentityRef: f.phoneNumberId,
      workspaceId: owner.workspaceId,
    });
    expect(world.writes).toEqual([
      { workspaceId: owner.workspaceId, channelId, accessToken: expect.any(String) },
    ]);
    const token = world.writes[0]!.accessToken;

    // Read/status: the roster and the setup snapshot show the connected channel and never a credential.
    const roster = await listInboxChannelRoster(f.session.apiClient, owner.workspaceId);
    expect(roster.items).toEqual([
      { id: channelId, type: 'whatsapp', displayName: 'Synthetic Store', status: 'connected' },
    ]);
    expect(JSON.stringify(roster)).not.toContain(token);
    const health = await getReceiptHealth(f.session.apiClient, { workspaceId: owner.workspaceId });
    expect(health.channels).toMatchObject({ total: 1, byStatus: { connected: 1 } });

    // Receive: a signed customer message opens the conversation on exactly this channel.
    const conversation = await f.openConversation();
    expect(conversation.channelId).toBe(channelId);

    // Reply: accepted for later dispatch; the provider is untouched until the sender runs.
    const { response, clientMessageId } = await f.reply(conversation.id, owner.userId);
    expect(response.status).toBe(202);
    const accepted = await response.json();
    expect(accepted).toMatchObject({ isPrivate: false, deliveryStatus: 'pending' });
    expect(provider).not.toHaveBeenCalled();
    expect(await sendOne(sender)).toBe(true);
    expect(provider).toHaveBeenCalledTimes(1);
    expect(provider.mock.calls[0]![0]).toMatchObject({
      workspaceId: owner.workspaceId,
      channelId,
      phoneNumberId: f.phoneNumberId,
      token,
      to: CUSTOMER_PHONE,
      payload: { kind: 'text', content: 'Hello from the seller' },
    });
    const sent = await f.stored(clientMessageId);
    expect(sent.message).toMatchObject({
      deliveryStatus: 'sent',
      senderMemberId: owner.memberId,
    });
    expect(sent.row).toMatchObject({ status: 'sent', attempts: 1, requestPayload: null });
    const providerMessageId = sent.message!.providerMessageId!;

    // Receipts: a read receipt that overtakes the delivered one settles on read, and the late delivered cannot regress it.
    expect(await f.webhook({ statuses: [{ id: providerMessageId, status: 'read' }] })).toBe(true);
    expect(await f.timelineState(conversation.id, sent.message!.id)).toBe('read');
    expect(await f.webhook({ statuses: [{ id: providerMessageId, status: 'delivered' }] })).toBe(
      true
    );
    expect(await f.timelineState(conversation.id, sent.message!.id)).toBe('read');
    expect(await sendOne(sender)).toBe(false);
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it('parks a receipt that arrives before the provider accepted the send and applies it once the id is recorded', async () => {
    const f = await fixture();
    const { owner, provider, sender } = f;
    await f.connect();
    const conversation = await f.openConversation();
    provider.mockImplementationOnce(async () => ({ providerMessageId: 'wamid.EARLY-ACCEPT' }));
    const { clientMessageId } = await f.reply(conversation.id, owner.userId);

    // The delivered receipt for an id nothing carries yet is held, not guessed onto a message.
    expect(await f.webhook({ statuses: [{ id: 'wamid.EARLY-ACCEPT', status: 'delivered' }] })).toBe(
      true
    );
    const held = await getReceiptHealth(f.session.apiClient, { workspaceId: owner.workspaceId });
    expect(held.receipts.failedByError.status_held).toBe(1);
    expect((await f.stored(clientMessageId)).message!.deliveryStatus).toBe('pending');

    // Once the send is accepted the parked receipt is recovered by the bounded retry, and nothing is sent twice.
    expect(await sendOne(sender)).toBe(true);
    expect((await f.stored(clientMessageId)).message).toMatchObject({
      providerMessageId: 'wamid.EARLY-ACCEPT',
      deliveryStatus: 'sent',
    });
    await f.makeReceiptsDue();
    expect(await drainOne(f.db)).toBe(true);
    expect((await f.stored(clientMessageId)).message!.deliveryStatus).toBe('delivered');
    const recovered = await getReceiptHealth(f.session.apiClient, {
      workspaceId: owner.workspaceId,
    });
    expect(recovered.receipts.byStatus).toMatchObject({ failed: 0, dead: 0 });
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it('refuses a send with a definitive provider failure, binds the replay to the sender, and retries once on request', async () => {
    const f = await fixture();
    const { db, owner, provider, sender } = f;
    await f.connect();
    const conversation = await f.openConversation();
    const colleague = await addMember(db, owner.workspaceId, WorkspaceRole.ADMIN);
    provider.mockRejectedValueOnce(REJECTED);

    const { response, clientMessageId } = await f.reply(conversation.id, owner.userId, 'Refused');
    expect(response.status).toBe(202);
    expect(await sendOne(sender)).toBe(true);
    const failed = await f.stored(clientMessageId);
    expect(failed.message).toMatchObject({
      deliveryStatus: 'failed',
      providerErrorCode: 'provider_rejected',
    });
    expect(failed.row).toMatchObject({ status: 'failed', lastErrorCode: 'provider_rejected' });

    // The same sender replaying the id is answered from storage, with the retry offered and no provider call.
    const body = { clientMessageId, text: 'Refused' };
    const replay = await f.call(
      `/conversations/${conversation.id}/messages`,
      owner.userId,
      'POST',
      body
    );
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ deliveryStatus: 'failed', retryEligible: true });
    // Another member, even with the same body, is not the member and user the send was bound to.
    const foreign = await f.call(
      `/conversations/${conversation.id}/messages`,
      colleague.userId,
      'POST',
      body
    );
    expect(foreign.status).toBe(409);
    expect(provider).toHaveBeenCalledTimes(1);

    // An explicit retry reuses the message and the id, is accepted once, and is not accepted again while queued.
    const retryPath = `/conversations/${conversation.id}/messages/${failed.message!.id}/retry`;
    const retried = await f.call(retryPath, owner.userId, 'POST', {});
    expect(retried.status).toBe(202);
    expect((await retried.json()).id).toBe(failed.message!.id);
    expect((await f.call(retryPath, owner.userId, 'POST', {})).status).toBe(409);
    expect(provider).toHaveBeenCalledTimes(1);
    expect(await sendOne(sender)).toBe(true);
    expect(provider).toHaveBeenCalledTimes(2);
    expect((await f.stored(clientMessageId)).message!.deliveryStatus).toBe('sent');

    // A sent message is not retryable, a replay does not send, and the queue is empty.
    expect((await f.call(retryPath, owner.userId, 'POST', {})).status).toBe(409);
    const settled = await f.call(
      `/conversations/${conversation.id}/messages`,
      owner.userId,
      'POST',
      body
    );
    expect(await settled.json()).toMatchObject({ retryEligible: false });
    expect(await sendOne(sender)).toBe(false);
    expect(provider).toHaveBeenCalledTimes(2);
  });

  it('follows disconnect and reconnect into the send path: no send while disconnected, and the new credential after a same-number reconnect', async () => {
    const f = await fixture();
    const { db, owner, world, provider, sender } = f;
    const first = await f.connect();
    const channelId = first.status.resultChannelId!;
    const conversation = await f.openConversation();
    const firstToken = world.writes[0]!.accessToken;
    const before = await f.reply(conversation.id, owner.userId, 'Before');
    await sendOne(sender);
    expect(provider.mock.calls[0]![0].token).toBe(firstToken);

    // Disconnect through the client: the credential is gone and the roster says so.
    const disconnected = await disconnectWhatsAppChannel(
      f.session.connectOptions,
      owner.workspaceId,
      channelId
    );
    expect(disconnected).toEqual({ channelId, status: 'disconnected' });
    expect(
      await db
        .select()
        .from(inboxChannelCredentials)
        .where(eq(inboxChannelCredentials.channelId, channelId))
    ).toHaveLength(0);
    const roster = await listInboxChannelRoster(f.session.apiClient, owner.workspaceId);
    expect(roster.items.map((item) => item.status)).toEqual(['disconnected']);

    // A new reply is refused before anything is queued; a replay of the earlier one still answers from storage.
    const refused = await f.reply(conversation.id, owner.userId, 'While disconnected');
    expect(refused.response.status).toBe(409);
    expect((await f.stored(refused.clientMessageId)).message).toBeUndefined();
    const replay = await f.call(
      `/conversations/${conversation.id}/messages`,
      owner.userId,
      'POST',
      {
        clientMessageId: before.clientMessageId,
        text: 'Before',
      }
    );
    expect(replay.status).toBe(200);
    expect(await sendOne(sender)).toBe(false);
    expect(provider).toHaveBeenCalledTimes(1);

    // A reconnect that finds a different number is refused and leaves the channel disconnected and unusable.
    const otherNumber = syntheticMetaId();
    const wrong = await startWhatsAppConnect(f.session.connectOptions, owner.workspaceId, {
      returnTarget: 'web',
      reconnectChannelId: channelId,
    });
    const wrongResult = await completeWhatsAppConnect(
      { baseUrl: ACCEPTANCE_BASE_URL, fetch: f.ticketClient.transport },
      owner.workspaceId,
      {
        ticket: ticketFromSetupUrl(wrong.setupUrl),
        code: 'synthetic-ok',
        wabaId: f.wabaId,
        phoneNumberId: otherNumber,
      }
    );
    expect(wrongResult).toMatchObject({ status: 'failed', failureReason: 'wrong_account' });
    expect(world.writes).toHaveLength(1);
    expect((await f.reply(conversation.id, owner.userId, 'Wrong number')).response.status).toBe(
      409
    );

    // The same number reconnects the same channel with a rotated credential, and the next send uses it.
    const again = await f.connect('synthetic-ok', channelId);
    expect(again.result.status).toBe('completed');
    expect(again.status.resultChannelId).toBe(channelId);
    expect(world.writes).toHaveLength(2);
    const secondToken = world.writes[1]!.accessToken;
    expect(secondToken).not.toBe(firstToken);
    const after = await f.reply(conversation.id, owner.userId, 'After');
    expect(after.response.status).toBe(202);
    await sendOne(sender);
    expect(provider).toHaveBeenCalledTimes(2);
    expect(provider.mock.calls[1]![0]).toMatchObject({ channelId, token: secondToken });
  });

  it('never lets a completion that is not confirmed ready send: the channel stays held and reports so', async () => {
    const f = await fixture({ scenario: 'quality_risk' });
    const { db, owner, provider, sender } = f;
    const held = await f.connect();
    expect(held.result).toMatchObject({ status: 'unknown', failureReason: 'not_ready' });
    expect(held.status).toMatchObject({ status: 'unknown', failureReason: 'not_ready' });
    // The client never treats an unconfirmed outcome as final, so a poll would keep waiting instead of declaring success.
    expect(connectAttemptRefetchInterval(held.status.status)).not.toBe(false);
    // The visit that polls it stops when the session ends or the visit closes, with no further request after the last answer.
    for (const [ending, expected] of [
      ['session', 'auth_lost'],
      ['visit', 'visit_ended'],
    ] as const) {
      const visit = new AbortController();
      const signedIn = new AbortController();
      const statuses: string[] = [];
      const requestsBefore = f.session.requests.length;
      const end = await pollConnectAttempt(
        f.session.connectOptions,
        owner.workspaceId,
        held.start.attemptId,
        {
          signal: visit.signal,
          authSignal: signedIn.signal,
          intervalMs: 1,
          onStatus: (status) => {
            statuses.push(status.status);
            (ending === 'session' ? signedIn : visit).abort();
          },
        }
      );
      expect(end).toBe(expected);
      expect(statuses).toEqual(['unknown']);
      expect(f.session.requests.length).toBe(requestsBefore + 1);
    }
    const channelId = held.status.resultChannelId!;
    const [channel] = await db.select().from(inboxChannels).where(eq(inboxChannels.id, channelId));
    expect(channel!.status).toBe('error');
    const roster = await listInboxChannelRoster(f.session.apiClient, owner.workspaceId);
    expect(roster.items.map((item) => item.status)).toEqual(['error']);
    const health = await getReceiptHealth(f.session.apiClient, { workspaceId: owner.workspaceId });
    expect(health.channels.byStatus.error).toBe(1);
    expect(health.channels.byStatus.connected).toBe(0);

    // A customer message that already exists on the held channel cannot be answered through the provider.
    const conversation = await f.openConversation();
    const refused = await f.reply(conversation.id, owner.userId);
    expect(refused.response.status).toBe(409);
    expect(await db.select().from(inboxOutbox)).toHaveLength(0);
    expect(await sendOne(sender)).toBe(false);
    expect(provider).not.toHaveBeenCalled();
  });

  it('recovers a completion whose answer never reached the client from the attempt status, and never completes twice', async () => {
    const f = await fixture();
    const { db, owner, world, synthetic } = f;
    const other = await connectTenant(db, WorkspaceRole.OWNER);
    const start = await startWhatsAppConnect(f.session.connectOptions, owner.workspaceId, {
      returnTarget: 'native',
    });
    const ticket = ticketFromSetupUrl(start.setupUrl);
    const input = {
      ticket,
      code: 'synthetic-ok',
      wabaId: f.wabaId,
      phoneNumberId: f.phoneNumberId,
    };
    const ticketClient = world.clientFor(null);
    const options = { baseUrl: ACCEPTANCE_BASE_URL, fetch: ticketClient.transport };

    // Scope: the ticket is bound to its workspace, and presenting it to another one changes nothing.
    await expect(completeWhatsAppConnect(options, other.workspaceId, input)).rejects.toMatchObject({
      status: 409,
    });
    expect(synthetic.calls).toEqual([]);

    // Offline: the request never left the device, so the server still holds the ticket open.
    world.setTransportMode('offline');
    await expect(completeWhatsAppConnect(options, owner.workspaceId, input)).rejects.toThrow(
      'synthetic network down'
    );
    world.setTransportMode('normal');
    expect(synthetic.calls).toEqual([]);
    expect(
      (await getConnectAttempt(f.session.connectOptions, owner.workspaceId, start.attemptId)).status
    ).toBe('open');

    // Lost answer: the server completed once, the client saw only an error and must read the status, not complete again.
    world.setTransportMode('lose_response');
    await expect(completeWhatsAppConnect(options, owner.workspaceId, input)).rejects.toThrow(
      'synthetic response lost'
    );
    world.setTransportMode('normal');
    const recovered = await getConnectAttempt(
      f.session.connectOptions,
      owner.workspaceId,
      start.attemptId
    );
    expect(recovered.status).toBe('completed');
    expect(synthetic.calls).toHaveLength(5);
    await expect(completeWhatsAppConnect(options, owner.workspaceId, input)).rejects.toBeInstanceOf(
      ApiError
    );
    expect(synthetic.calls).toHaveLength(5);
    expect(world.writes).toHaveLength(1);
    expect(
      await db.select().from(inboxChannels).where(eq(inboxChannels.workspaceId, owner.workspaceId))
    ).toHaveLength(1);
    // Every completion request carried no session: the ticket was the only credential.
    expect(ticketClient.requests.every((request) => request.cookie === null)).toBe(true);
    expect(ticketClient.requests.every((request) => request.credentials === 'omit')).toBe(true);
  });

  it('checks the current session user and membership again at the send boundary, and keeps workspaces apart', async () => {
    const f = await fixture();
    const { db, owner, world, provider, sender } = f;
    await f.connect();
    const conversation = await f.openConversation();
    const outsider = await connectTenant(db, WorkspaceRole.OWNER);

    // Another workspace's owner cannot reach this conversation at all.
    const crossed = await f.call(
      `/conversations/${conversation.id}/messages`,
      outsider.userId,
      'POST',
      { clientMessageId: randomUUID(), text: 'Not mine' }
    );
    expect(crossed.status).toBe(404);
    expect((await crossed.json()).error.code).toBe(API_ERROR_CODES.WORKSPACE_NOT_FOUND);

    // The member is removed while the session still claims the membership: the send re-checks and is refused.
    await db
      .update(workspaceMembers)
      .set({ removedAt: new Date() })
      .where(and(eq(workspaceMembers.id, owner.memberId)));
    world.claimMembership(owner, { memberId: owner.memberId, role: WorkspaceRole.OWNER });
    const refused = await f.reply(conversation.id, owner.userId);
    // The transaction's own actor check answers as an unknown workspace, not as a permission error.
    expect(refused.response.status).toBe(404);
    expect((await refused.response.json()).error.code).toBe(API_ERROR_CODES.WORKSPACE_NOT_FOUND);
    expect((await f.stored(refused.clientMessageId)).message).toBeUndefined();
    expect(await db.select().from(inboxOutbox)).toHaveLength(0);
    expect(await sendOne(sender)).toBe(false);
    expect(provider).not.toHaveBeenCalled();
  });

  it('keeps provider sending hard off: a reply is refused before any row exists while reads and notes still work', async () => {
    const f = await fixture({ providerSends: false });
    const { db, owner, provider, sender } = f;
    await f.connect();
    const conversation = await f.openConversation();

    const refused = await f.reply(conversation.id, owner.userId);
    expect(refused.response.status).toBe(503);
    expect((await f.stored(refused.clientMessageId)).message).toBeUndefined();
    expect(await db.select().from(inboxOutbox)).toHaveLength(0);
    expect(await sendOne(sender)).toBe(false);
    expect(provider).not.toHaveBeenCalled();

    // A private note never reaches a provider, and the reads the seller relies on are unaffected.
    const note = await f.call(`/conversations/${conversation.id}/messages`, owner.userId, 'POST', {
      clientMessageId: randomUUID(),
      text: 'Internal only',
      isPrivate: true,
    });
    expect(note.status).toBe(201);
    expect(await db.select().from(inboxOutbox)).toHaveLength(0);
    const roster = await listInboxChannelRoster(f.session.apiClient, owner.workspaceId);
    expect(roster.items.map((item) => item.status)).toEqual(['connected']);
    const health = await getReceiptHealth(f.session.apiClient, { workspaceId: owner.workspaceId });
    expect(health.channels.byStatus.connected).toBe(1);
  });

  it('refuses a completion after the ticket expired, reads the attempt as expired, and lets a fresh attempt connect', async () => {
    const f = await fixture();
    const { db, owner, synthetic, world } = f;
    const start = await startWhatsAppConnect(f.session.connectOptions, owner.workspaceId, {
      returnTarget: 'web',
    });
    await db
      .update(inboxConnectAttempts)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(inboxConnectAttempts.id, start.attemptId));

    await expect(
      completeWhatsAppConnect(
        { baseUrl: ACCEPTANCE_BASE_URL, fetch: f.ticketClient.transport },
        owner.workspaceId,
        {
          ticket: ticketFromSetupUrl(start.setupUrl),
          code: 'synthetic-ok',
          wabaId: f.wabaId,
          phoneNumberId: f.phoneNumberId,
        }
      )
    ).rejects.toMatchObject({ status: 409, code: API_ERROR_CODES.CONNECT_ATTEMPT_INVALID });
    expect(synthetic.calls).toEqual([]);
    expect(world.writes).toEqual([]);
    expect(await db.select().from(inboxChannels)).toHaveLength(0);
    const expired = await getConnectAttempt(
      f.session.connectOptions,
      owner.workspaceId,
      start.attemptId
    );
    expect(expired.status).toBe('expired');
    expect(connectAttemptRefetchInterval(expired.status)).toBe(false);

    // An expired link blocks nothing: the next attempt connects.
    const next = await f.connect();
    expect(next.result.status).toBe('completed');
    expect(synthetic.calls).toHaveLength(5);
  });

  it('never resends an ambiguous provider outcome on its own, and retries only with proof and an acknowledged duplicate risk', async () => {
    const f = await fixture();
    const { db, owner, provider, sender } = f;
    await f.connect();
    const conversation = await f.openConversation();
    provider.mockRejectedValueOnce(AMBIGUOUS);
    const { response, clientMessageId } = await f.reply(
      conversation.id,
      owner.userId,
      'Maybe delivered'
    );
    expect(response.status).toBe(202);
    expect(await sendOne(sender)).toBe(true);
    expect(provider).toHaveBeenCalledTimes(1);

    // Nothing resends it: not the next sweep, not an expired lease, and the stale sweep abandons it exactly once.
    expect(await sendOne(sender)).toBe(false);
    await db.update(inboxOutbox).set({ lockedUntil: new Date(0) });
    expect(await sendOne(sender)).toBe(false);
    expect(await abandonStale(db)).toBe(1);
    expect(await abandonStale(db)).toBe(0);
    const abandoned = await f.stored(clientMessageId);
    expect(abandoned.row).toMatchObject({ status: 'abandoned', lastErrorCode: 'unknown_outcome' });
    expect(abandoned.message).toMatchObject({ deliveryStatus: 'pending', sendAbandoned: true });
    expect(provider).toHaveBeenCalledTimes(1);

    const sendPath = `/conversations/${conversation.id}/messages`;
    const replay = await f.call(sendPath, owner.userId, 'POST', {
      clientMessageId,
      text: 'Maybe delivered',
    });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ sendAbandoned: true, retryEligible: true });

    // The stored text is gone, so a retry must prove the original and must accept the duplicate risk.
    const retryPath = `${sendPath}/${abandoned.message!.id}/retry`;
    const noProof = await f.call(retryPath, owner.userId, 'POST', {});
    expect(noProof.status).toBe(422);
    expect((await noProof.json()).error).toMatchObject({
      code: API_ERROR_CODES.VALIDATION_FAILED,
      fields: { content: 'required' },
    });
    const otherText = await f.call(retryPath, owner.userId, 'POST', {
      content: { text: 'Something else' },
    });
    expect(otherText.status).toBe(409);
    expect((await otherText.json()).error.code).toBe(API_ERROR_CODES.IDEMPOTENCY_CONFLICT);
    const unacknowledged = await f.call(retryPath, owner.userId, 'POST', {
      content: { text: 'Maybe delivered' },
    });
    expect(unacknowledged.status).toBe(422);
    expect((await unacknowledged.json()).error).toMatchObject({
      fields: { acknowledgeDuplicate: 'required' },
    });
    expect(provider).toHaveBeenCalledTimes(1);

    const retried = await f.call(retryPath, owner.userId, 'POST', {
      content: { text: 'Maybe delivered' },
      acknowledgeDuplicate: true,
    });
    expect(retried.status).toBe(202);
    expect(await sendOne(sender)).toBe(true);
    expect(provider).toHaveBeenCalledTimes(2);
    expect((await f.stored(clientMessageId)).row?.status).toBe('sent');
    expect(await sendOne(sender)).toBe(false);
  });
});
