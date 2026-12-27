import { randomBytes, randomUUID } from 'node:crypto';
import { WorkspaceRole } from '@repo/contracts';
import { Hono } from 'hono';
import { eq, sql } from 'drizzle-orm';
import {
  inboxChannelCredentials,
  inboxChannels,
  inboxContacts,
  inboxMessages,
  inboxOutbox,
  whatsappTemplates,
} from '@repo/database';
import {
  abandonStale,
  claimOutbox,
  credentialContext,
  sendOne,
} from '../../src/modules/inbox/loops/outboxSender';
import { delivery, receive } from '../../src/modules/inbox/messages';
import { retryMessage, sendMessage } from '../../src/modules/inbox/outbound';
import { timeline } from '../../src/modules/inbox/queries';
import { createInboxRoutes } from '../../src/modules/inbox/routes';
import type { WhatsappSendInput } from '../../src/modules/integrations/metaNative/whatsapp/whatsappSendMessage';
import { createSecretBox, createSecretKeyring } from '../../src/secrets';
import { inboxTenant } from '../utils/inboxFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

const TOKEN = 'SYNTHETIC_token_canary';
const ambiguous = { type: 'graph', httpStatus: 0, safeMessage: 'unknown_outcome' };
let test: TestDatabase;
beforeAll(async () => {
  test = await createTestDatabase();
});
afterAll(async () => {
  await test?.dispose();
});
beforeEach(async () => {
  await test.truncateAll();
});

// Seed an open reply window, an encrypted credential and a fake provider for one tenant.
async function fixture() {
  const { db } = test;
  const tenant = await inboxTenant(db);
  const { workspaceId, channelId, memberId } = tenant;
  const inbound = await receive(workspaceId, db, {
    channelId,
    providerMessageId: 'first',
    kind: 'text',
    origin: 'customer',
    content: 'Hello',
    identityRef: '919999999999',
    providerCreatedAt: new Date(Date.now() - 1000),
  });
  if (inbound.status !== 'inserted') throw new Error('Fixture failed');
  const secrets = createSecretBox(
    createSecretKeyring({ encryptionKey: randomBytes(32).toString('base64'), keyId: 'k1' })
  );
  const credentialId = randomUUID();
  await db.insert(inboxChannelCredentials).values({
    id: credentialId,
    workspaceId,
    channelId,
    keyId: 'k1',
    accessTokenEnc: secrets.encrypt(TOKEN, credentialContext(workspaceId, credentialId)),
  });
  const provider = jest.fn<Promise<{ providerMessageId: string }>, [WhatsappSendInput]>(
    async () => ({ providerMessageId: 'wamid.' + randomUUID() })
  );
  const deps = { db, secrets, provider };
  const conversationId = inbound.conversationId;
  const text = (content: string, clientMessageId = randomUUID()) => ({
    conversationId,
    memberId,
    clientMessageId,
    kind: 'text' as const,
    content,
    isPrivate: false as const,
  });
  const state = async (clientMessageId: string) => {
    const [message] = await db
      .select()
      .from(inboxMessages)
      .where(eq(inboxMessages.clientMessageId, clientMessageId));
    const [row] = await db
      .select()
      .from(inboxOutbox)
      .where(eq(inboxOutbox.clientMessageId, clientMessageId));
    return { message: message!, row: row! };
  };
  const expireLease = () => db.update(inboxOutbox).set({ lockedUntil: new Date(0) });
  return { ...tenant, db, deps, provider, conversationId, text, state, expireLease, secrets };
}

describe('Outbound WhatsApp send', () => {
  it('dispatches once with the decrypted token and replays without another call', async () => {
    const { deps, provider, db, workspaceId, text, state, channelId } = await fixture();
    const input = text('Hi there');
    const first = await sendMessage(workspaceId, db, input);
    expect(first).toMatchObject({ replayed: false, message: { deliveryStatus: 'pending' } });
    expect(provider).not.toHaveBeenCalled();
    expect(await sendOne(deps)).toBe(true);
    expect(provider).toHaveBeenCalledTimes(1);
    const sent = provider.mock.calls[0]![0];
    expect(sent).toMatchObject({
      workspaceId,
      channelId,
      token: TOKEN,
      to: '919999999999',
      payload: { kind: 'text', content: 'Hi there' },
    });
    const { message, row } = await state(input.clientMessageId);
    expect(message).toMatchObject({ deliveryStatus: 'sent', sendAbandoned: false });
    expect(message.providerMessageId).toMatch(/^wamid\./);
    expect(row).toMatchObject({ status: 'sent', requestPayload: null, attempts: 1 });
    const replay = await sendMessage(workspaceId, db, input);
    expect(replay).toMatchObject({ replayed: true, retryEligible: false });
    await expect(sendMessage(workspaceId, db, { ...input, content: 'Different' })).rejects.toThrow(
      'idempotency_conflict'
    );
    expect(await sendOne(deps)).toBe(false);
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it('stores private notes locally without an outbox row or provider call', async () => {
    const { deps, provider, db, workspaceId, text } = await fixture();
    const note = await sendMessage(workspaceId, db, { ...text('Internal'), isPrivate: true });
    expect(note.message.isPrivate).toBe(true);
    expect(await db.select().from(inboxOutbox)).toHaveLength(0);
    expect(await sendOne(deps)).toBe(false);
    expect(provider).not.toHaveBeenCalled();
  });

  it('defers a local budget refusal but fails a provider throttle', async () => {
    const { deps, provider, db, workspaceId, memberId, conversationId, text, state } =
      await fixture();
    const deferred = text('Budget');
    await sendMessage(workspaceId, db, deferred);
    provider.mockRejectedValueOnce({
      type: 'budget',
      httpStatus: 429,
      safeMessage: 'rate_limited',
    });
    expect(await sendOne(deps)).toBe(true);
    let current = await state(deferred.clientMessageId);
    expect(current.row.status).toBe('pending');
    expect(current.row.requestPayload).not.toBeNull();
    expect(current.row.lockedUntil!.getTime()).toBeGreaterThan(Date.now());
    expect(current.message.deliveryStatus).toBe('pending');
    // The deferral deadline holds the row back; once it passes the same row is claimed again.
    expect(await sendOne(deps)).toBe(false);
    await db.update(inboxOutbox).set({ lockedUntil: new Date(0) });
    expect(await sendOne(deps)).toBe(true);
    expect((await state(deferred.clientMessageId)).row).toMatchObject({
      status: 'sent',
      attempts: 2,
    });
    const throttled = text('Throttled');
    await sendMessage(workspaceId, db, throttled);
    provider.mockRejectedValueOnce({ type: 'graph', httpStatus: 429, safeMessage: 'rate_limited' });
    await sendOne(deps);
    current = await state(throttled.clientMessageId);
    expect(current.row).toMatchObject({ status: 'failed', lastErrorCode: 'rate_limited' });
    expect(current.message).toMatchObject({
      deliveryStatus: 'failed',
      providerErrorCode: 'rate_limited',
    });
    expect(provider).toHaveBeenCalledTimes(3);
    // An explicit retry reuses the same message row and makes exactly one more call.
    const retried = await retryMessage(workspaceId, db, {
      conversationId,
      messageId: current.message.id,
      memberId,
      acknowledgeDuplicate: false,
    });
    expect(retried.id).toBe(current.message.id);
    await expect(
      retryMessage(workspaceId, db, {
        conversationId,
        messageId: current.message.id,
        memberId,
        acknowledgeDuplicate: false,
      })
    ).rejects.toThrow('retry_not_allowed');
    await sendOne(deps);
    expect(provider).toHaveBeenCalledTimes(4);
    expect((await state(throttled.clientMessageId)).row.status).toBe('sent');
  });

  it('never resends an ambiguous attempt and requires proof plus acknowledgement to retry', async () => {
    const { deps, provider, db, workspaceId, memberId, conversationId, text, state, expireLease } =
      await fixture();
    const input = text('Maybe delivered');
    await sendMessage(workspaceId, db, input);
    provider.mockRejectedValueOnce(ambiguous);
    await sendOne(deps);
    let current = await state(input.clientMessageId);
    expect(current.row.status).toBe('sending');
    // A live lease blocks the sweep and a second claim; nothing is called twice.
    expect(await abandonStale(db)).toBe(0);
    expect(await sendOne(deps)).toBe(false);
    await expireLease();
    expect(await sendOne(deps)).toBe(false);
    expect(await abandonStale(db)).toBe(1);
    expect(await abandonStale(db)).toBe(0);
    current = await state(input.clientMessageId);
    expect(current.row).toMatchObject({
      status: 'abandoned',
      requestPayload: null,
      lastErrorCode: 'unknown_outcome',
    });
    expect(current.message).toMatchObject({ deliveryStatus: 'pending', sendAbandoned: true });
    expect(current.message.replayExpiresAt).not.toBeNull();
    expect(await sendOne(deps)).toBe(false);
    expect(provider).toHaveBeenCalledTimes(1);
    const replay = await sendMessage(workspaceId, db, input);
    expect(replay).toMatchObject({ replayed: true, retryEligible: true });
    const retry = (extra: object) =>
      retryMessage(workspaceId, db, {
        conversationId,
        messageId: current.message.id,
        memberId,
        acknowledgeDuplicate: false,
        ...extra,
      });
    await expect(retry({})).rejects.toMatchObject({
      message: 'validation_failed',
      fields: { content: 'required' },
    });
    await expect(retry({ content: { kind: 'text', content: 'Other' } })).rejects.toThrow(
      'idempotency_conflict'
    );
    await expect(
      retry({ content: { kind: 'text', content: input.content } })
    ).rejects.toMatchObject({
      message: 'validation_failed',
      fields: { acknowledgeDuplicate: 'required' },
    });
    expect(provider).toHaveBeenCalledTimes(1);
    const result = await retry({
      content: { kind: 'text', content: input.content },
      acknowledgeDuplicate: true,
    });
    expect(result).toMatchObject({ deliveryStatus: 'pending', sendAbandoned: false });
    await sendOne(deps);
    expect(provider).toHaveBeenCalledTimes(2);
    expect((await state(input.clientMessageId)).row.status).toBe('sent');
  });

  it('recovers a late failure only with the canonical payload and never retries a blocked send', async () => {
    const { deps, provider, db, workspaceId, memberId, conversationId, text, state } =
      await fixture();
    const input = text('Accepted then failed');
    await sendMessage(workspaceId, db, input);
    await sendOne(deps);
    const accepted = await state(input.clientMessageId);
    await delivery(
      workspaceId,
      db,
      accepted.message.id,
      'failed',
      accepted.message.providerMessageId!,
      'late'
    );
    const failed = await state(input.clientMessageId);
    expect(failed.row).toMatchObject({
      status: 'failed',
      requestPayload: null,
      retryBlocked: false,
    });
    expect(failed.message.deliveryStatus).toBe('failed');
    const retry = (extra: object) =>
      retryMessage(workspaceId, db, {
        conversationId,
        messageId: accepted.message.id,
        memberId,
        acknowledgeDuplicate: false,
        ...extra,
      });
    await expect(retry({})).rejects.toMatchObject({ fields: { content: 'required' } });
    await expect(retry({ content: { kind: 'text', content: 'Tampered' } })).rejects.toThrow(
      'idempotency_conflict'
    );
    await retry({ content: { kind: 'text', content: input.content } });
    await sendOne(deps);
    expect(provider).toHaveBeenCalledTimes(2);
    const recovered = await state(input.clientMessageId);
    expect(recovered.row.status).toBe('sent');
    expect(recovered.message.providerMessageId).not.toBe(accepted.message.providerMessageId);
    // A multipart or unconfirmed block keeps the send unretryable even with the payload.
    await db.update(inboxOutbox).set({ status: 'failed', retryBlocked: true });
    await expect(retry({ content: { kind: 'text', content: input.content } })).rejects.toThrow(
      'retry_not_allowed'
    );
  });

  it('records a completed call even if the sweep abandoned the same attempt', async () => {
    const { deps, provider, db, workspaceId, text, state, expireLease } = await fixture();
    const input = text('Slow provider');
    await sendMessage(workspaceId, db, input);
    provider.mockImplementationOnce(async () => {
      await expireLease();
      await abandonStale(db);
      return { providerMessageId: 'wamid.slow' };
    });
    await sendOne(deps);
    const { message, row } = await state(input.clientMessageId);
    expect(row.status).toBe('sent');
    expect(message).toMatchObject({
      deliveryStatus: 'sent',
      sendAbandoned: false,
      providerMessageId: 'wamid.slow',
    });
  });

  it('lets only one of two concurrent senders dispatch a row', async () => {
    const { deps, provider, db, workspaceId, text } = await fixture();
    await sendMessage(workspaceId, db, text('Once'));
    const results = await Promise.all([sendOne(deps), sendOne(deps)]);
    expect(results.sort()).toEqual([false, true]);
    expect(provider).toHaveBeenCalledTimes(1);
    await sendMessage(workspaceId, db, text('Two'));
    const claims = await Promise.all([claimOutbox(db), claimOutbox(db)]);
    expect(claims.filter(Boolean)).toHaveLength(1);
  });

  it('rechecks the hold, window, channel and credentials before any provider call', async () => {
    const { deps, provider, db, workspaceId, channelId, text, state } = await fixture();
    const held = text('Held');
    await sendMessage(workspaceId, db, held);
    await db.update(inboxContacts).set({ identityReviewPending: true });
    await sendOne(deps);
    expect((await state(held.clientMessageId)).row).toMatchObject({
      status: 'failed',
      lastErrorCode: 'validation_failed',
    });
    await db.update(inboxContacts).set({ identityReviewPending: false });
    const closed = text('Closed');
    await sendMessage(workspaceId, db, closed);
    await db.execute(
      sql`update inbox_conversations set last_incoming_at = now() - interval '2 days'`
    );
    await sendOne(deps);
    expect((await state(closed.clientMessageId)).row.lastErrorCode).toBe('window_expired');
    await db.execute(sql`update inbox_conversations set last_incoming_at = now()`);
    const disconnected = text('Disconnected');
    await sendMessage(workspaceId, db, disconnected);
    await db.update(inboxChannels).set({ status: 'reauthorization_required' });
    await sendOne(deps);
    expect((await state(disconnected.clientMessageId)).row.lastErrorCode).toBe(
      'channel_disconnected'
    );
    await db.update(inboxChannels).set({ status: 'connected' });
    const orphan = text('No credential');
    await sendMessage(workspaceId, db, orphan);
    await db
      .delete(inboxChannelCredentials)
      .where(eq(inboxChannelCredentials.channelId, channelId));
    await sendOne(deps);
    expect((await state(orphan.clientMessageId)).row.lastErrorCode).toBe('channel_disconnected');
    expect(provider).not.toHaveBeenCalled();
  });

  it('sends only approved templates with positional parameters and stays inside the workspace', async () => {
    const { deps, provider, db, workspaceId, channelId, conversationId, memberId, state } =
      await fixture();
    await db.insert(whatsappTemplates).values({
      workspaceId,
      channelId,
      name: 'order_update',
      language: 'en',
      status: 'APPROVED',
      lastSyncedAt: new Date(),
      components: [
        { type: 'BODY', text: 'Hi {{1}}, order {{2}} is ready' },
        { type: 'BUTTONS', buttons: [{ type: 'URL', url: 'https://example.test/{{1}}' }] },
      ],
    });
    const template = {
      conversationId,
      memberId,
      clientMessageId: randomUUID(),
      kind: 'template' as const,
      content: '',
      name: 'order_update',
      language: 'en',
      params: ['Asha', '1001', 'track'],
      isPrivate: false as const,
    };
    await sendMessage(workspaceId, db, template);
    await sendOne(deps);
    expect(provider.mock.calls[0]![0].payload).toEqual({
      kind: 'template',
      name: 'order_update',
      language: 'en',
      components: [
        {
          type: 'body',
          parameters: [
            { type: 'text', text: 'Asha' },
            { type: 'text', text: '1001' },
          ],
        },
        {
          type: 'button',
          sub_type: 'url',
          index: '0',
          parameters: [{ type: 'text', text: 'track' }],
        },
      ],
    });
    expect((await state(template.clientMessageId)).row.status).toBe('sent');
    await expect(
      sendMessage(workspaceId, db, {
        ...template,
        clientMessageId: randomUUID(),
        name: 'unknown',
      })
    ).rejects.toThrow('template_not_approved');
    await expect(
      sendMessage(workspaceId, db, { ...template, clientMessageId: randomUUID(), params: ['x'] })
    ).rejects.toThrow('template_params_invalid');
    // A template revoked after enqueue stops queued dispatch before any provider call.
    const queued = { ...template, clientMessageId: randomUUID() };
    await sendMessage(workspaceId, db, queued);
    await db.update(whatsappTemplates).set({ status: 'PAUSED' });
    await sendOne(deps);
    expect((await state(queued.clientMessageId)).row.lastErrorCode).toBe('template_not_approved');
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it('refuses cross-tenant retries and disconnected channels, and never exposes the token', async () => {
    const { deps, db, workspaceId, memberId, conversationId, text, state } = await fixture();
    const input = text('Failed');
    await sendMessage(workspaceId, db, input);
    deps.provider.mockRejectedValueOnce({
      type: 'graph',
      httpStatus: 400,
      safeMessage: 'provider_rejected',
    });
    await sendOne(deps);
    const { message } = await state(input.clientMessageId);
    expect(message.providerErrorCode).toBe('provider_rejected');
    const other = await inboxTenant(db);
    await expect(
      retryMessage(other.workspaceId, db, {
        conversationId,
        messageId: message.id,
        memberId: other.memberId,
        acknowledgeDuplicate: false,
      })
    ).rejects.toThrow('message_not_found');
    await expect(
      retryMessage(workspaceId, db, {
        conversationId: randomUUID(),
        messageId: message.id,
        memberId,
        acknowledgeDuplicate: false,
      })
    ).rejects.toThrow('message_not_found');
    await db.update(inboxChannels).set({ status: 'disconnected' });
    await expect(
      retryMessage(workspaceId, db, {
        conversationId,
        messageId: message.id,
        memberId,
        acknowledgeDuplicate: false,
      })
    ).rejects.toThrow('channel_disconnected');
    await expect(sendMessage(workspaceId, db, text('After'))).rejects.toThrow(
      'channel_disconnected'
    );
    const items = (await timeline(workspaceId, db, memberId, conversationId)).items;
    expect(
      JSON.stringify(items, (_key, value) => (typeof value === 'bigint' ? String(value) : value))
    ).not.toContain(TOKEN);
  });
});

describe('Outbound HTTP', () => {
  it('accepts, replays, refuses other tenants and retries through the mounted router', async () => {
    const { deps, provider, db, workspaceId, memberId, conversationId } = await fixture();
    const other = await inboxTenant(db);
    const members: Record<string, string> = {
      [workspaceId]: memberId,
      [other.workspaceId]: other.memberId,
    };
    const app = new Hono().route(
      '/',
      createInboxRoutes({
        db,
        outbound: { sendMessage, retryMessage },
        getSessionUser: async () => ({ id: 'user', name: 'Seller', role: 'user' }),
        findMembership: async (id) =>
          members[id] ? { memberId: members[id], role: WorkspaceRole.AGENT } : null,
      })
    );
    const thread = (id = workspaceId) =>
      `/api/workspaces/${id}/inbox/conversations/${conversationId}`;
    const post = (path: string, body: unknown, id = workspaceId) =>
      app.request(thread(id) + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const clientMessageId = randomUUID();
    const accepted = await post('/messages', { clientMessageId, text: 'Hello' });
    expect(accepted.status).toBe(202);
    const body = await accepted.json();
    expect(Object.keys(body).sort()).toEqual([
      'conversationId',
      'deliveryStatus',
      'id',
      'partialDelivery',
      'retryEligible',
      'sendAbandoned',
    ]);
    expect((await post('/messages', { clientMessageId, text: 'Hello' })).status).toBe(200);
    const conflict = await post('/messages', { clientMessageId, text: 'Other' });
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).error.code).toBe('idempotency_conflict');
    expect(
      (await post('/messages', { clientMessageId: randomUUID(), text: 'Hi' }, other.workspaceId))
        .status
    ).toBe(404);
    provider.mockRejectedValueOnce({
      type: 'graph',
      httpStatus: 400,
      safeMessage: 'provider_rejected',
    });
    await sendOne(deps);
    const history = await (await app.request(thread() + '/timeline')).json();
    expect(history.items[0].message).toMatchObject({
      deliveryStatus: 'failed',
      retryEligible: true,
      deliveryError: { code: 'provider_rejected' },
    });
    expect((await post(`/messages/${body.id}/retry`, {}, other.workspaceId)).status).toBe(404);
    expect((await post(`/messages/${body.id}/retry`, {})).status).toBe(202);
    const again = await post(`/messages/${body.id}/retry`, {});
    expect(again.status).toBe(409);
    expect((await again.json()).error.code).toBe('retry_not_allowed');
    await sendOne(deps);
    expect(provider).toHaveBeenCalledTimes(2);
    const template = await post('/messages', {
      clientMessageId: randomUUID(),
      template: { name: 'missing', language: 'en' },
    });
    expect(template.status).toBe(422);
    expect((await template.json()).error.code).toBe('template_not_approved');
    const note = await post('/messages', {
      clientMessageId: randomUUID(),
      text: 'Note',
      isPrivate: true,
    });
    expect(note.status).toBe(201);
    await db.execute(
      sql`update inbox_conversations set last_incoming_at = now() - interval '2 days'`
    );
    const closed = await post('/messages', { clientMessageId: randomUUID(), text: 'Late' });
    expect(closed.status).toBe(409);
    expect((await closed.json()).error.code).toBe('window_expired');
    await db.update(inboxContacts).set({ identityReviewPending: true });
    await db.execute(sql`update inbox_conversations set last_incoming_at = now()`);
    const blocked = await post('/messages', { clientMessageId: randomUUID(), text: 'Held' });
    expect(blocked.status).toBe(422);
    expect((await blocked.json()).error.fields).toEqual({ recipient: 'blocked' });
  });
});

describe('Retry eligibility agreement', () => {
  it('reports the same answer on the timeline, the replay and the retry route', async () => {
    const { deps, provider, db, workspaceId, memberId, conversationId, text, state, expireLease } =
      await fixture();
    const eligible = async (clientMessageId: ReturnType<typeof randomUUID>, content: string) => {
      const { message } = await state(clientMessageId);
      const timelineValue = (await timeline(workspaceId, db, memberId, conversationId)).items.find(
        (item) => 'message' in item && item.message.id === message.id
      );
      const replay = await sendMessage(workspaceId, db, text(content, clientMessageId));
      const attempt = await retryMessage(workspaceId, db, {
        conversationId,
        messageId: message.id,
        memberId,
        acknowledgeDuplicate: true,
        content: { kind: 'text', content },
      }).then(
        () => true,
        () => false
      );
      return {
        timeline: timelineValue && 'message' in timelineValue ? timelineValue.retryEligible : null,
        replay: replay.retryEligible,
        retry: attempt,
      };
    };
    const failed = text('Refused');
    await sendMessage(workspaceId, db, failed);
    provider.mockRejectedValueOnce({
      type: 'graph',
      httpStatus: 400,
      safeMessage: 'provider_rejected',
    });
    await sendOne(deps);
    const abandoned = text('Unconfirmed');
    await sendMessage(workspaceId, db, abandoned);
    provider.mockRejectedValueOnce(ambiguous);
    await sendOne(deps);
    await expireLease();
    await abandonStale(db);
    const lateFailed = text('Late failure');
    await sendMessage(workspaceId, db, lateFailed);
    await sendOne(deps);
    const accepted = await state(lateFailed.clientMessageId);
    await delivery(
      workspaceId,
      db,
      accepted.message.id,
      'failed',
      accepted.message.providerMessageId!
    );
    const sent = text('Delivered');
    await sendMessage(workspaceId, db, sent);
    await sendOne(deps);
    const all = { timeline: true, replay: true, retry: true };
    expect(await eligible(failed.clientMessageId, 'Refused')).toEqual(all);
    expect(await eligible(abandoned.clientMessageId, 'Unconfirmed')).toEqual(all);
    expect(await eligible(lateFailed.clientMessageId, 'Late failure')).toEqual(all);
    expect(await eligible(sent.clientMessageId, 'Delivered')).toEqual({
      timeline: false,
      replay: false,
      retry: false,
    });
  });

  it('keeps the abandoned marker and denies retry after the outbox row is cleaned up', async () => {
    const { deps, provider, db, workspaceId, memberId, conversationId, text, state, expireLease } =
      await fixture();
    const input = text('Unconfirmed');
    await sendMessage(workspaceId, db, input);
    provider.mockRejectedValueOnce(ambiguous);
    await sendOne(deps);
    await expireLease();
    await abandonStale(db);
    await db.delete(inboxOutbox);
    const { message } = await state(input.clientMessageId);
    const item = (await timeline(workspaceId, db, memberId, conversationId)).items.find(
      (entry) => 'message' in entry && entry.message.id === message.id
    );
    expect(item).toMatchObject({ retryEligible: false, message: { sendAbandoned: true } });
  });
});
