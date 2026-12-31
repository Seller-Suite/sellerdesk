import { randomBytes, randomUUID } from 'node:crypto';
import { WorkspaceRole } from '@repo/contracts';
import { Hono } from 'hono';
import { eq, sql } from 'drizzle-orm';
import {
  inboxChannelCredentials,
  inboxChannels,
  inboxContacts,
  inboxConversations,
  inboxMessages,
  inboxOutbox,
  inboxSendAttempts,
  whatsappTemplates,
} from '@repo/database';
import {
  abandonStale,
  claimOutbox,
  credentialContext,
  sendOne,
} from '../../src/modules/inbox/loops/outboxSender';
import { delivery, receive } from '../../src/modules/inbox/messages';
import { createOutbound } from '../../src/modules/inbox/outbound';
import { timeline } from '../../src/modules/inbox/queries';
import { createInboxRoutes } from '../../src/modules/inbox/routes';
import type { WhatsappSendInput } from '../../src/modules/integrations/metaNative/whatsapp/whatsappSendMessage';
import { createSecretBox, createSecretKeyring } from '../../src/secrets';
import { inboxTenant, actingAs } from '../utils/inboxFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

const { sendMessage, retryMessage } = createOutbound(true);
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
    ...actingAs(memberId),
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
      ...actingAs(memberId),
      acknowledgeDuplicate: false,
    });
    expect(retried.id).toBe(current.message.id);
    await expect(
      retryMessage(workspaceId, db, {
        conversationId,
        messageId: current.message.id,
        ...actingAs(memberId),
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
        ...actingAs(memberId),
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
        ...actingAs(memberId),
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
      ...actingAs(memberId),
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
        ...actingAs(other.memberId),
        acknowledgeDuplicate: false,
      })
    ).rejects.toThrow('message_not_found');
    await expect(
      retryMessage(workspaceId, db, {
        conversationId: randomUUID(),
        messageId: message.id,
        ...actingAs(memberId),
        acknowledgeDuplicate: false,
      })
    ).rejects.toThrow('message_not_found');
    await db.update(inboxChannels).set({ status: 'disconnected' });
    await expect(
      retryMessage(workspaceId, db, {
        conversationId,
        messageId: message.id,
        ...actingAs(memberId),
        acknowledgeDuplicate: false,
      })
    ).rejects.toThrow('channel_disconnected');
    await expect(sendMessage(workspaceId, db, text('After'))).rejects.toThrow(
      'channel_disconnected'
    );
    const items = (await timeline(workspaceId, db, actingAs(memberId), conversationId)).items;
    expect(
      JSON.stringify(items, (_key, value) => (typeof value === 'bigint' ? String(value) : value))
    ).not.toContain(TOKEN);
  });
});

describe('Template identity retention', () => {
  // Seed the approved template and the send that every case below starts from.
  async function templated() {
    const f = await fixture();
    const { db, workspaceId, channelId, conversationId, memberId } = f;
    await db.insert(whatsappTemplates).values({
      workspaceId,
      channelId,
      name: 'welcome',
      language: 'en',
      status: 'APPROVED',
      lastSyncedAt: new Date(),
      components: [{ type: 'BODY', text: 'Hi {{1}}' }],
    });
    const input = {
      conversationId,
      ...actingAs(memberId),
      clientMessageId: randomUUID(),
      kind: 'template' as const,
      content: '',
      name: 'welcome',
      language: 'en',
      params: ['Asha'],
      isPrivate: false as const,
    };
    await sendMessage(workspaceId, db, input);
    await f.deps.provider.mockClear();
    await sendOne(f.deps);
    const accepted = await f.state(input.clientMessageId);
    await delivery(
      workspaceId,
      db,
      accepted.message.id,
      'failed',
      accepted.message.providerMessageId!,
      'late'
    );
    const content = {
      kind: 'template' as const,
      name: 'welcome',
      language: 'en',
      params: ['Asha'],
    };
    const retry = (extra: object = {}) =>
      retryMessage(workspaceId, db, {
        conversationId,
        messageId: accepted.message.id,
        ...actingAs(memberId),
        acknowledgeDuplicate: false,
        ...extra,
      });
    // The timeline flag and the replay answer must agree for the same message.
    const eligibility = async () => {
      const item = (await timeline(workspaceId, db, actingAs(memberId), conversationId)).items.find(
        (entry) => 'message' in entry && entry.message.id === accepted.message.id
      );
      return {
        timeline: item && 'retryEligible' in item ? item.retryEligible : undefined,
        replay: (await sendMessage(workspaceId, db, input)).retryEligible,
      };
    };
    return { ...f, input, accepted, content, retry, eligibility };
  }

  it('keeps only the name and language after acceptance and never the parameters', async () => {
    const { state, input, db } = await templated();
    const { row } = await state(input.clientMessageId);
    expect(row).toMatchObject({
      status: 'failed',
      requestPayload: null,
      templateName: 'welcome',
      templateLanguage: 'en',
    });
    expect(JSON.stringify(row)).not.toContain('Asha');
    expect(JSON.stringify(await db.select().from(inboxSendAttempts))).not.toContain('Asha');
  });

  it('shows and allows the retry of a late failure from the retained identity plus the original', async () => {
    const { eligibility, retry, content, state, input } = await templated();
    expect(await eligibility()).toEqual({ timeline: true, replay: true });
    await expect(retry()).rejects.toMatchObject({ fields: { content: 'required' } });
    await expect(retry({ content: { ...content, params: ['Other'] } })).rejects.toThrow(
      'idempotency_conflict'
    );
    await expect(retry({ content: { ...content, language: 'hi' } })).rejects.toThrow(
      'idempotency_conflict'
    );
    await retry({ content });
    const { row, message } = await state(input.clientMessageId);
    expect(row).toMatchObject({ status: 'pending', templateName: 'welcome' });
    expect(row.requestPayload).toMatchObject({ params: ['Asha'] });
    expect(message.deliveryStatus).toBe('pending');
  });

  it('fails closed without the retained identity or an approved template', async () => {
    const { eligibility, retry, content, db, workspaceId } = await templated();
    await db.execute(sql`update inbox_outbox set template_name=null, template_language=null`);
    expect(await eligibility()).toEqual({ timeline: false, replay: false });
    await expect(retry({ content })).rejects.toThrow('template_not_approved');
    await db.execute(sql`update inbox_outbox set template_name='welcome', template_language='en'`);
    await db.update(whatsappTemplates).set({ status: 'PAUSED' });
    expect(await eligibility()).toEqual({ timeline: false, replay: false });
    await expect(retry({ content })).rejects.toThrow('template_not_approved');
    await db.update(whatsappTemplates).set({ status: 'APPROVED' });
    expect(await eligibility()).toEqual({ timeline: true, replay: true });
    expect(workspaceId).toBeDefined();
  });

  it('rejects a half-retained identity at the database', async () => {
    const { db } = await templated();
    await expect(db.execute(sql`update inbox_outbox set template_language=null`)).rejects.toThrow();
    await expect(
      db.execute(sql`update inbox_outbox set kind='text', template_name='x', template_language='y'`)
    ).rejects.toThrow();
  });
});

describe('Attempt-scoped delivery correlation', () => {
  // Send once, accept it as the first attempt, then fail it late so a retry is possible.
  async function lateFailed() {
    const f = await fixture();
    const { db, workspaceId, conversationId, memberId, text, state } = f;
    const input = text('Accepted then failed');
    await sendMessage(workspaceId, db, input);
    await sendOne(f.deps);
    const first = await state(input.clientMessageId);
    const wamid1 = first.message.providerMessageId!;
    const id = first.message.id;
    await delivery(workspaceId, db, id, 'failed', wamid1, 'late');
    const retry = (extra: object = {}) =>
      retryMessage(workspaceId, db, {
        conversationId,
        messageId: id,
        ...actingAs(memberId),
        acknowledgeDuplicate: false,
        content: { kind: 'text', content: input.content },
        ...extra,
      });
    const attemptsOf = async () =>
      (await db.select().from(inboxSendAttempts).orderBy(inboxSendAttempts.attempt)).map(
        (attempt) => ({
          attempt: attempt.attempt,
          id: attempt.providerMessageId,
          status: attempt.status,
        })
      );
    return { ...f, input, id, wamid1, retry, attemptsOf };
  }

  it('records the provider id of every accepted attempt, and a retry no longer loses it', async () => {
    const { attemptsOf, wamid1, retry, state, input } = await lateFailed();
    expect(await attemptsOf()).toEqual([{ attempt: 1, id: wamid1, status: 'failed' }]);
    await retry();
    expect((await state(input.clientMessageId)).message.providerMessageId).toBeNull();
    expect(await attemptsOf()).toEqual([{ attempt: 1, id: wamid1, status: 'failed' }]);
  });

  it('settles a queued retry with a late delivery of the first attempt and sends nothing more', async () => {
    const { deps, provider, db, workspaceId, id, wamid1, retry, state, input, attemptsOf } =
      await lateFailed();
    await retry();
    await delivery(workspaceId, db, id, 'delivered', wamid1);
    const { message, row } = await state(input.clientMessageId);
    expect(message).toMatchObject({
      deliveryStatus: 'delivered',
      providerMessageId: wamid1,
      sendAbandoned: false,
    });
    expect(row).toMatchObject({ status: 'sent', requestPayload: null, providerMessageId: wamid1 });
    expect(await sendOne(deps)).toBe(false);
    expect(provider).toHaveBeenCalledTimes(1);
    expect(await attemptsOf()).toEqual([{ attempt: 1, id: wamid1, status: 'delivered' }]);
  });

  it('keeps a late first-attempt receipt from settling a newer attempt and records both', async () => {
    const { deps, provider, db, workspaceId, id, wamid1, retry, state, input, attemptsOf } =
      await lateFailed();
    await retry();
    let duringFlight: Awaited<ReturnType<typeof state>> | undefined;
    provider.mockImplementationOnce(async () => {
      await delivery(workspaceId, db, id, 'delivered', wamid1);
      duringFlight = await state(input.clientMessageId);
      return { providerMessageId: 'wamid.second' };
    });
    await sendOne(deps);
    expect(duringFlight?.message).toMatchObject({
      deliveryStatus: 'pending',
      providerMessageId: null,
    });
    expect(duringFlight?.row.status).toBe('sending');
    expect((await state(input.clientMessageId)).message).toMatchObject({
      deliveryStatus: 'sent',
      providerMessageId: 'wamid.second',
    });
    expect(await attemptsOf()).toEqual([
      { attempt: 1, id: wamid1, status: 'delivered' },
      { attempt: 2, id: 'wamid.second', status: 'sent' },
    ]);
    expect(provider).toHaveBeenCalledTimes(2);
    await delivery(workspaceId, db, id, 'delivered', 'wamid.second');
    expect((await state(input.clientMessageId)).message.deliveryStatus).toBe('delivered');
    expect(await sendOne(deps)).toBe(false);
  });

  it('keeps an old receipt off the message once the newer attempt was accepted', async () => {
    const { deps, db, workspaceId, id, wamid1, retry, state, input, attemptsOf } =
      await lateFailed();
    await retry();
    await sendOne(deps);
    await delivery(workspaceId, db, id, 'delivered', wamid1);
    const { message } = await state(input.clientMessageId);
    expect(message.deliveryStatus).toBe('sent');
    expect(message.providerMessageId).not.toBe(wamid1);
    expect((await attemptsOf()).map((attempt) => attempt.status)).toEqual(['delivered', 'sent']);
  });

  it('records a slow first attempt that finishes after its row was abandoned and requeued', async () => {
    const { deps, provider, db, workspaceId, id, wamid1, retry, state, input, attemptsOf } =
      await lateFailed();
    await retry();
    provider.mockImplementationOnce(async () => {
      await db.update(inboxOutbox).set({ lockedUntil: new Date(0) });
      await abandonStale(db);
      await retry({ acknowledgeDuplicate: true });
      return { providerMessageId: 'wamid.slow' };
    });
    expect(await sendOne(deps)).toBe(true);
    const { message, row } = await state(input.clientMessageId);
    // The queued retry was cancelled by the completed call: one provider call, never two.
    expect(message).toMatchObject({ deliveryStatus: 'sent', providerMessageId: 'wamid.slow' });
    expect(row).toMatchObject({ status: 'sent', requestPayload: null });
    expect(await sendOne(deps)).toBe(false);
    expect(provider).toHaveBeenCalledTimes(2);
    expect(await attemptsOf()).toEqual([
      { attempt: 1, id: wamid1, status: 'failed' },
      { attempt: 2, id: 'wamid.slow', status: 'sent' },
    ]);
    expect(id).toBeDefined();
    expect(workspaceId).toBeDefined();
  });

  it('lets a slow first call settle its own message and cancels the queued retry', async () => {
    const f = await fixture();
    const { deps, provider, db, workspaceId, conversationId, memberId, text, state, expireLease } =
      f;
    const input = text('Slow first call');
    await sendMessage(workspaceId, db, input);
    provider.mockImplementationOnce(async () => {
      await expireLease();
      await abandonStale(db);
      const { message } = await state(input.clientMessageId);
      await retryMessage(workspaceId, db, {
        conversationId,
        messageId: message.id,
        ...actingAs(memberId),
        acknowledgeDuplicate: true,
        content: { kind: 'text', content: input.content },
      });
      return { providerMessageId: 'wamid.slow' };
    });
    await sendOne(deps);
    const { message, row } = await state(input.clientMessageId);
    expect(message).toMatchObject({ deliveryStatus: 'sent', providerMessageId: 'wamid.slow' });
    expect(row).toMatchObject({ status: 'sent', requestPayload: null, attempts: 1 });
    expect(await sendOne(deps)).toBe(false);
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it('records both calls truthfully when a slow worker finishes after a newer dispatch', async () => {
    const f = await fixture();
    const { deps, provider, db, workspaceId, conversationId, memberId, text, state, expireLease } =
      f;
    const input = text('Slow then retried');
    await sendMessage(workspaceId, db, input);
    provider.mockImplementationOnce(async () => {
      await expireLease();
      await abandonStale(db);
      const { message } = await state(input.clientMessageId);
      await retryMessage(workspaceId, db, {
        conversationId,
        messageId: message.id,
        ...actingAs(memberId),
        acknowledgeDuplicate: true,
        content: { kind: 'text', content: input.content },
      });
      // The retry is claimed and accepted while the first call is still outstanding.
      await sendOne(deps);
      return { providerMessageId: 'wamid.slow' };
    });
    provider.mockResolvedValueOnce({ providerMessageId: 'wamid.newer' });
    await sendOne(deps);
    expect(provider).toHaveBeenCalledTimes(2);
    expect(await sendOne(deps)).toBe(false);
    const { message, row } = await state(input.clientMessageId);
    expect(message).toMatchObject({ deliveryStatus: 'sent', providerMessageId: 'wamid.newer' });
    expect(row.status).toBe('sent');
    const ids = (await db.select().from(inboxSendAttempts)).map(
      (attempt) => attempt.providerMessageId
    );
    expect(ids.sort()).toEqual(['wamid.newer', 'wamid.slow']);
  });

  it('hides and refuses a retry once an earlier attempt is known to be accepted', async () => {
    const { deps, provider, db, workspaceId, input, id, wamid1, retry, state } = await lateFailed();
    await retry();
    provider.mockRejectedValueOnce({
      type: 'graph',
      httpStatus: 400,
      safeMessage: 'provider_rejected',
    });
    await sendOne(deps);
    expect((await state(input.clientMessageId)).row.status).toBe('failed');
    expect((await sendMessage(workspaceId, db, input)).retryEligible).toBe(true);
    await db
      .update(inboxSendAttempts)
      .set({ status: 'delivered' })
      .where(eq(inboxSendAttempts.providerMessageId, wamid1));
    expect((await sendMessage(workspaceId, db, input)).retryEligible).toBe(false);
    const settled = await retry();
    expect(settled).toMatchObject({ id, deliveryStatus: 'delivered', providerMessageId: wamid1 });
    expect(provider).toHaveBeenCalledTimes(2);
    expect(await sendOne(deps)).toBe(false);
    await expect(retry()).rejects.toThrow('retry_not_allowed');
  });

  it('settles on the first attempt when the retry is refused while that attempt was accepted', async () => {
    const { deps, provider, db, workspaceId, id, wamid1, retry, state, input, attemptsOf } =
      await lateFailed();
    await retry();
    provider.mockImplementationOnce(async () => {
      await delivery(workspaceId, db, id, 'delivered', wamid1);
      throw { type: 'graph', httpStatus: 400, safeMessage: 'provider_rejected' };
    });
    await sendOne(deps);
    const { message, row } = await state(input.clientMessageId);
    expect(message).toMatchObject({
      deliveryStatus: 'delivered',
      providerMessageId: wamid1,
      providerErrorCode: null,
    });
    expect(row).toMatchObject({ status: 'sent', requestPayload: null });
    expect((await sendMessage(workspaceId, db, input)).retryEligible).toBe(false);
    expect(await attemptsOf()).toEqual([{ attempt: 1, id: wamid1, status: 'delivered' }]);
    expect(await sendOne(deps)).toBe(false);
  });

  it('keeps the warning of an abandoned retry while recording the accepted first attempt', async () => {
    const { deps, provider, db, workspaceId, id, wamid1, retry, state, input, expireLease } =
      await lateFailed();
    await retry();
    provider.mockImplementationOnce(async () => {
      await delivery(workspaceId, db, id, 'delivered', wamid1);
      throw ambiguous;
    });
    await sendOne(deps);
    await expireLease();
    expect(await abandonStale(db)).toBe(1);
    const { message, row } = await state(input.clientMessageId);
    // The retry may also have gone out, so its unknown outcome stays visible; nothing is resent.
    expect(message).toMatchObject({
      deliveryStatus: 'pending',
      providerMessageId: null,
      sendAbandoned: true,
    });
    expect(row).toMatchObject({ status: 'abandoned', lastErrorCode: 'unknown_outcome' });
    expect((await sendMessage(workspaceId, db, input)).retryEligible).toBe(false);
    await expect(retry({ acknowledgeDuplicate: true })).rejects.toThrow('retry_not_allowed');
    expect(await sendOne(deps)).toBe(false);
    expect(provider).toHaveBeenCalledTimes(2);
  });

  it('lets a slow first call correct the failure of the retry that overtook it', async () => {
    const { deps, provider, db, workspaceId, conversationId, memberId, text, state, expireLease } =
      await fixture();
    const input = text('Slow then refused');
    await sendMessage(workspaceId, db, input);
    provider.mockImplementationOnce(async () => {
      await expireLease();
      await abandonStale(db);
      const { message } = await state(input.clientMessageId);
      await retryMessage(workspaceId, db, {
        conversationId,
        messageId: message.id,
        ...actingAs(memberId),
        acknowledgeDuplicate: true,
        content: { kind: 'text', content: input.content },
      });
      provider.mockRejectedValueOnce({
        type: 'graph',
        httpStatus: 400,
        safeMessage: 'provider_rejected',
      });
      await sendOne(deps);
      expect((await state(input.clientMessageId)).message.deliveryStatus).toBe('failed');
      return { providerMessageId: 'wamid.slow' };
    });
    await sendOne(deps);
    const { message, row } = await state(input.clientMessageId);
    expect(message).toMatchObject({
      deliveryStatus: 'sent',
      providerMessageId: 'wamid.slow',
      providerErrorCode: null,
    });
    expect(row.status).toBe('sent');
    expect((await sendMessage(workspaceId, db, input)).retryEligible).toBe(false);
  });

  it('does not duplicate the message when an earlier attempt is echoed after a retry', async () => {
    const { db, workspaceId, channelId, wamid1, retry } = await lateFailed();
    await retry();
    const before = (await db.select().from(inboxMessages)).length;
    const result = await receive(workspaceId, db, {
      channelId,
      providerMessageId: wamid1,
      kind: 'text',
      origin: 'native_echo',
      content: 'Accepted then failed',
      identityRef: '919999999999',
      providerCreatedAt: new Date(),
    });
    expect(result.status).toBe('duplicate');
    expect(await db.select().from(inboxMessages)).toHaveLength(before);
  });

  it('sends nothing more when a budget refusal follows an old acceptance recorded mid-flight', async () => {
    const { deps, provider, db, workspaceId, id, wamid1, retry, state, input, attemptsOf } =
      await lateFailed();
    await retry();
    provider.mockImplementationOnce(async () => {
      await delivery(workspaceId, db, id, 'delivered', wamid1);
      throw { type: 'budget', httpStatus: 429, safeMessage: 'rate_limited' };
    });
    await sendOne(deps);
    const { message, row } = await state(input.clientMessageId);
    expect(message).toMatchObject({ deliveryStatus: 'delivered', providerMessageId: wamid1 });
    expect(row).toMatchObject({ status: 'sent', requestPayload: null });
    // Every later tick, even after any backoff, finds nothing to send.
    await db.update(inboxOutbox).set({ lockedUntil: new Date(0) });
    expect(await sendOne(deps)).toBe(false);
    expect(await sendOne(deps)).toBe(false);
    expect(provider).toHaveBeenCalledTimes(2);
    expect(await attemptsOf()).toEqual([{ attempt: 1, id: wamid1, status: 'delivered' }]);
  });

  it('keeps the normal backoff for a budget refusal when no earlier attempt was accepted', async () => {
    const { deps, provider, db, workspaceId, text, state } = await fixture();
    const input = text('Budget only');
    await sendMessage(workspaceId, db, input);
    provider.mockRejectedValueOnce({
      type: 'budget',
      httpStatus: 429,
      safeMessage: 'rate_limited',
    });
    await sendOne(deps);
    const { row } = await state(input.clientMessageId);
    expect(row.status).toBe('pending');
    expect(row.lockedUntil!.getTime()).toBeGreaterThan(Date.now());
  });

  it('does not call the provider when an earlier accepted attempt is already known', async () => {
    const { deps, provider, db, workspaceId, channelId, id, retry, state, input } =
      await lateFailed();
    await retry();
    await db.insert(inboxSendAttempts).values({
      workspaceId,
      channelId,
      messageId: id,
      attempt: 1,
      providerMessageId: 'wamid.known',
      status: 'delivered',
    });
    expect(await sendOne(deps)).toBe(true);
    expect(provider).toHaveBeenCalledTimes(1);
    const { message, row } = await state(input.clientMessageId);
    expect(message).toMatchObject({
      deliveryStatus: 'delivered',
      providerMessageId: 'wamid.known',
    });
    expect(row.status).toBe('sent');
    expect(await sendOne(deps)).toBe(false);
  });

  it('removes an early echo of an earlier attempt and repairs the preview without changing delivery state', async () => {
    const f = await fixture();
    const { deps, provider, db, workspaceId, channelId, conversationId, memberId, text, state } = f;
    const input = text('Original wording');
    await sendMessage(workspaceId, db, input);
    provider.mockImplementationOnce(async () => {
      await f.expireLease();
      await abandonStale(db);
      const { message } = await state(input.clientMessageId);
      await retryMessage(workspaceId, db, {
        conversationId,
        messageId: message.id,
        ...actingAs(memberId),
        acknowledgeDuplicate: true,
        content: { kind: 'text', content: input.content },
      });
      provider.mockImplementationOnce(async () => {
        // The phone's echo of the first call lands before its provider id is known here.
        const echo = await receive(workspaceId, db, {
          channelId,
          providerMessageId: 'wamid.slow',
          kind: 'text',
          origin: 'native_echo',
          content: 'Echoed copy',
          identityRef: '919999999999',
          providerCreatedAt: new Date(),
        });
        expect(echo.status).toBe('inserted');
        return { providerMessageId: 'wamid.newer' };
      });
      await sendOne(deps);
      return { providerMessageId: 'wamid.slow' };
    });
    await sendOne(deps);
    expect(provider).toHaveBeenCalledTimes(2);
    const rows = await db.select().from(inboxMessages);
    expect(rows.filter((row) => row.origin === 'native_echo')).toHaveLength(0);
    const { message } = await state(input.clientMessageId);
    expect(message).toMatchObject({ deliveryStatus: 'sent', providerMessageId: 'wamid.newer' });
    const [thread] = await db
      .select({ preview: inboxConversations.lastMessagePreview })
      .from(inboxConversations);
    expect(thread?.preview).toBe('Original wording');
  });

  it('repairs an early echo while the newer attempt is still sending and leaves the message pending', async () => {
    const f = await fixture();
    const { deps, provider, db, workspaceId, channelId, conversationId, memberId, text, state } = f;
    const input = text('Original wording');
    await sendMessage(workspaceId, db, input);
    const humanReplySeq = async () =>
      (await db.select({ seq: inboxConversations.lastHumanReplySeq }).from(inboxConversations))[0]!
        .seq;
    const during: {
      message?: Awaited<ReturnType<typeof state>>;
      echoes: number;
      preview?: string | null;
      seq?: bigint;
      seqBefore?: bigint;
    } = { echoes: -1 };
    provider.mockImplementationOnce(async () => {
      await f.expireLease();
      await abandonStale(db);
      const { message } = await state(input.clientMessageId);
      await retryMessage(workspaceId, db, {
        conversationId,
        messageId: message.id,
        ...actingAs(memberId),
        acknowledgeDuplicate: true,
        content: { kind: 'text', content: input.content },
      });
      provider.mockImplementationOnce(async () => {
        during.seqBefore = await humanReplySeq();
        const echo = await receive(workspaceId, db, {
          channelId,
          providerMessageId: 'wamid.slow',
          kind: 'text',
          origin: 'native_echo',
          content: 'Echoed copy',
          identityRef: '919999999999',
          providerCreatedAt: new Date(),
        });
        expect(echo.status).toBe('inserted');
        expect(await humanReplySeq()).not.toBe(during.seqBefore);
        // The first call finishes while this attempt is still sending.
        await delivery(workspaceId, db, message.id, 'sent', 'wamid.slow', undefined, 1);
        during.message = await state(input.clientMessageId);
        during.echoes = (await db.select().from(inboxMessages)).filter(
          (row) => row.origin === 'native_echo'
        ).length;
        during.preview = (
          await db
            .select({ preview: inboxConversations.lastMessagePreview })
            .from(inboxConversations)
        )[0]!.preview;
        during.seq = await humanReplySeq();
        return { providerMessageId: 'wamid.newer' };
      });
      await sendOne(deps);
      return { providerMessageId: 'wamid.slow' };
    });
    await sendOne(deps);
    expect(during.echoes).toBe(0);
    expect(during.preview).toBe('Original wording');
    expect(during.seq).toBe(during.seqBefore);
    expect(during.message?.message).toMatchObject({
      deliveryStatus: 'pending',
      providerMessageId: null,
    });
    expect(during.message?.row.status).toBe('sending');
    const { message, row } = await state(input.clientMessageId);
    expect(message).toMatchObject({ deliveryStatus: 'sent', providerMessageId: 'wamid.newer' });
    expect(row.status).toBe('sent');
    expect(
      (await db.select().from(inboxSendAttempts)).map((attempt) => attempt.providerMessageId).sort()
    ).toEqual(['wamid.newer', 'wamid.slow']);
    expect(provider).toHaveBeenCalledTimes(2);
  });

  it('applies a late first-attempt delivery after a locally failed retry', async () => {
    const { deps, provider, db, workspaceId, id, wamid1, retry, state, input } = await lateFailed();
    await retry();
    await db.update(inboxChannels).set({ status: 'reauthorization_required' });
    await sendOne(deps);
    expect((await state(input.clientMessageId)).row.status).toBe('failed');
    await delivery(workspaceId, db, id, 'delivered', wamid1);
    expect((await state(input.clientMessageId)).message).toMatchObject({
      deliveryStatus: 'delivered',
      providerMessageId: wamid1,
    });
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it('keeps the warning of a newer abandoned retry when an older attempt is accepted late', async () => {
    const f = await fixture();
    const { deps, provider, db, workspaceId, conversationId, memberId, text, state, expireLease } =
      f;
    const input = text('Both outcomes unknown');
    await sendMessage(workspaceId, db, input);
    provider.mockRejectedValueOnce(ambiguous);
    await sendOne(deps);
    await expireLease();
    await abandonStale(db);
    const { message: first } = await state(input.clientMessageId);
    const retry = (extra: object = {}) =>
      retryMessage(workspaceId, db, {
        conversationId,
        messageId: first.id,
        ...actingAs(memberId),
        acknowledgeDuplicate: true,
        content: { kind: 'text', content: input.content },
        ...extra,
      });
    await retry();
    provider.mockRejectedValueOnce(ambiguous);
    await sendOne(deps);
    await expireLease();
    expect(await abandonStale(db)).toBe(1);
    const before = await state(input.clientMessageId);
    expect(before.message.sendAbandoned).toBe(true);
    expect(before.row).toMatchObject({ status: 'abandoned', attempts: 2 });
    const ledger = async () =>
      (await db.select().from(inboxSendAttempts).orderBy(inboxSendAttempts.attempt)).map(
        (attempt) => [attempt.attempt, attempt.providerMessageId, attempt.status]
      );
    // Another tenant cannot reach this message's attempts.
    const other = await inboxTenant(db);
    await delivery(other.workspaceId, db, first.id, 'sent', 'wamid.A', undefined, 1);
    expect(await ledger()).toEqual([]);
    await delivery(workspaceId, db, first.id, 'sent', 'wamid.A', undefined, 1);
    await delivery(workspaceId, db, first.id, 'delivered', 'wamid.A');
    const after = await state(input.clientMessageId);
    expect(after.message).toMatchObject({
      deliveryStatus: 'pending',
      providerMessageId: null,
      sendAbandoned: true,
      version: before.message.version,
    });
    expect(after.row).toMatchObject({
      status: 'abandoned',
      lastErrorCode: 'unknown_outcome',
      attempts: 2,
    });
    expect(await ledger()).toEqual([[1, 'wamid.A', 'delivered']]);
    expect(await sendOne(deps)).toBe(false);
    await expect(retry()).rejects.toThrow('retry_not_allowed');
    expect(provider).toHaveBeenCalledTimes(2);
    // The newest attempt's own confirmed receipt resolves its warning.
    await delivery(workspaceId, db, first.id, 'delivered', 'wamid.B', undefined, 2);
    const settled = await state(input.clientMessageId);
    expect(settled.message).toMatchObject({
      deliveryStatus: 'delivered',
      providerMessageId: 'wamid.B',
      sendAbandoned: false,
    });
    expect(settled.row).toMatchObject({ status: 'sent', providerMessageId: 'wamid.B' });
    expect(await ledger()).toEqual([
      [1, 'wamid.A', 'delivered'],
      [2, 'wamid.B', 'delivered'],
    ]);
    expect(provider).toHaveBeenCalledTimes(2);
  });

  it('reconciles an earlier read when the newest attempt fails after it was accepted', async () => {
    const { deps, provider, db, workspaceId, id, wamid1, retry, state, input, attemptsOf } =
      await lateFailed();
    await retry();
    provider.mockImplementationOnce(async () => {
      await delivery(workspaceId, db, id, 'read', wamid1);
      return { providerMessageId: 'wamid.second' };
    });
    await sendOne(deps);
    expect((await state(input.clientMessageId)).message.providerMessageId).toBe('wamid.second');
    await delivery(workspaceId, db, id, 'failed', 'wamid.second', 'rejected');
    const { message, row } = await state(input.clientMessageId);
    expect(message).toMatchObject({
      deliveryStatus: 'read',
      providerMessageId: wamid1,
      providerErrorCode: null,
      sendAbandoned: false,
    });
    expect(row).toMatchObject({ status: 'sent', providerMessageId: wamid1, lastErrorCode: null });
    expect(await attemptsOf()).toEqual([
      { attempt: 1, id: wamid1, status: 'read' },
      { attempt: 2, id: 'wamid.second', status: 'failed' },
    ]);
    expect(await sendOne(deps)).toBe(false);
    await expect(retry({ acknowledgeDuplicate: true })).rejects.toThrow('retry_not_allowed');
    expect(provider).toHaveBeenCalledTimes(2);
  });

  it('reconciles an earlier delivery that arrives after the newest attempt failed, and keeps it', async () => {
    const { deps, provider, db, workspaceId, id, wamid1, retry, state, input, attemptsOf } =
      await lateFailed();
    await retry();
    await sendOne(deps);
    const wamid2 = (await state(input.clientMessageId)).message.providerMessageId!;
    await delivery(workspaceId, db, id, 'failed', wamid2, 'rejected');
    expect((await state(input.clientMessageId)).message).toMatchObject({
      deliveryStatus: 'failed',
      providerMessageId: wamid2,
    });
    await delivery(workspaceId, db, id, 'delivered', wamid1);
    const { message, row } = await state(input.clientMessageId);
    expect(message).toMatchObject({
      deliveryStatus: 'delivered',
      providerMessageId: wamid1,
      providerErrorCode: null,
    });
    expect(row).toMatchObject({ status: 'sent', providerMessageId: wamid1 });
    // A late correction of the failed attempt must not take the message back.
    await delivery(workspaceId, db, id, 'delivered', wamid2);
    expect((await state(input.clientMessageId)).message.providerMessageId).toBe(wamid1);
    expect((await attemptsOf()).map((attempt) => attempt.status)).toEqual([
      'delivered',
      'delivered',
    ]);
    expect(await sendOne(deps)).toBe(false);
    expect(provider).toHaveBeenCalledTimes(2);
  });

  it('lets the retry route reconcile an earlier acceptance recorded behind a terminal failure', async () => {
    const { deps, provider, db, workspaceId, id, wamid1, retry, state, input } = await lateFailed();
    await retry();
    await sendOne(deps);
    const wamid2 = (await state(input.clientMessageId)).message.providerMessageId!;
    await delivery(workspaceId, db, id, 'failed', wamid2, 'rejected');
    await db
      .update(inboxSendAttempts)
      .set({ status: 'delivered' })
      .where(eq(inboxSendAttempts.providerMessageId, wamid1));
    expect((await state(input.clientMessageId)).message.deliveryStatus).toBe('failed');
    const settled = await retry({ acknowledgeDuplicate: true });
    expect(settled).toMatchObject({ deliveryStatus: 'delivered', providerMessageId: wamid1 });
    expect((await state(input.clientMessageId)).row.status).toBe('sent');
    expect(await sendOne(deps)).toBe(false);
    expect(provider).toHaveBeenCalledTimes(2);
  });
});

describe('Fenced local failure', () => {
  it('leaves message and outbox consistent when the lease expires before the refusal is recorded', async () => {
    const { deps, provider, db, text, workspaceId, state, expireLease } = await fixture();
    const input = text('Lease lost');
    await sendMessage(workspaceId, db, input);
    provider.mockImplementationOnce(async () => {
      await expireLease();
      throw { type: 'graph', httpStatus: 400, safeMessage: 'provider_rejected' };
    });
    await sendOne(deps);
    let current = await state(input.clientMessageId);
    expect(current.row.status).toBe('sending');
    expect(current.message).toMatchObject({ deliveryStatus: 'pending', providerErrorCode: null });
    expect(await abandonStale(db)).toBe(1);
    current = await state(input.clientMessageId);
    expect(current.row.status).toBe('abandoned');
    expect(current.message).toMatchObject({ deliveryStatus: 'pending', sendAbandoned: true });
  });
});

describe('No sender configured', () => {
  it('refuses new provider sends and retries before writing, but not notes or replays', async () => {
    const { db, deps, workspaceId, memberId, conversationId, text, state } = await fixture();
    const closed = createOutbound(false);
    const accepted = text('Queued before');
    await sendMessage(workspaceId, db, accepted);
    await sendOne(deps);
    const counts = async () => [
      (await db.select().from(inboxMessages)).length,
      (await db.select().from(inboxOutbox)).length,
    ];
    const before = await counts();
    await expect(closed.sendMessage(workspaceId, db, text('Refused'))).rejects.toThrow(
      'service_unavailable'
    );
    expect(await counts()).toEqual(before);
    const replay = await closed.sendMessage(workspaceId, db, accepted);
    expect(replay).toMatchObject({ replayed: true });
    const note = await closed.sendMessage(workspaceId, db, {
      ...text('Internal'),
      isPrivate: true,
    });
    expect(note.message.isPrivate).toBe(true);
    const { message } = await state(accepted.clientMessageId);
    await delivery(workspaceId, db, message.id, 'failed', message.providerMessageId!, 'late');
    await expect(
      closed.retryMessage(workspaceId, db, {
        conversationId,
        messageId: message.id,
        ...actingAs(memberId),
        acknowledgeDuplicate: false,
        content: { kind: 'text', content: accepted.content },
      })
    ).rejects.toThrow('service_unavailable');
    expect((await state(accepted.clientMessageId)).row.status).toBe('failed');
  });

  it('offers no retry on the timeline or a replay while no sender runs', async () => {
    const { db, deps, workspaceId, memberId, conversationId, text, state } = await fixture();
    const input = text('Failed late');
    await sendMessage(workspaceId, db, input);
    await sendOne(deps);
    const { message } = await state(input.clientMessageId);
    await delivery(workspaceId, db, message.id, 'failed', message.providerMessageId!, 'late');
    const eligible = async (offered: boolean) => {
      const items = (
        await timeline(workspaceId, db, actingAs(memberId), conversationId, undefined, 30, offered)
      ).items;
      const item = items.find((entry) => 'message' in entry && entry.message.id === message.id);
      return item && 'retryEligible' in item ? item.retryEligible : undefined;
    };
    expect(await eligible(true)).toBe(true);
    expect(await eligible(false)).toBe(false);
    expect((await sendMessage(workspaceId, db, input)).retryEligible).toBe(true);
    expect((await createOutbound(false).sendMessage(workspaceId, db, input)).retryEligible).toBe(
      false
    );
  });

  it('treats a UUID in another letter case as the same request', async () => {
    const { db, deps, workspaceId, memberId, conversationId, text } = await fixture();
    const input = text('Same request');
    await sendMessage(workspaceId, db, input);
    await sendOne(deps);
    const shouted = {
      ...input,
      conversationId: conversationId.toUpperCase(),
      ...actingAs(memberId),
      memberId: memberId.toUpperCase(),
      clientMessageId: input.clientMessageId.toUpperCase(),
    };
    expect(await sendMessage(workspaceId, db, shouted)).toMatchObject({ replayed: true });
    await expect(
      sendMessage(workspaceId, db, { ...shouted, content: 'Different' })
    ).rejects.toThrow('idempotency_conflict');
  });

  it('replays instead of failing when the same UUID arrives concurrently in another case', async () => {
    const { db, workspaceId, text } = await fixture();
    const input = text('Racing');
    const results = await Promise.allSettled([
      sendMessage(workspaceId, db, input),
      sendMessage(workspaceId, db, {
        ...input,
        clientMessageId: input.clientMessageId.toUpperCase(),
      }),
    ]);
    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled']);
    const replayed = results.map(
      (result) => (result as PromiseFulfilledResult<{ replayed: boolean }>).value.replayed
    );
    expect(replayed.sort()).toEqual([false, true]);
    expect(await db.select().from(inboxOutbox)).toHaveLength(1);
  });

  it('accepts literal markers in a note over HTTP but refuses them for provider-bound text', async () => {
    const { db, workspaceId, memberId, userId, conversationId } = await fixture();
    const app = new Hono().route(
      '/',
      createInboxRoutes({
        db,
        outbound: createOutbound(true),
        getSessionUser: async () => ({ id: userId, name: 'Seller', role: 'user' }),
        findMembership: async () => ({ memberId, role: WorkspaceRole.AGENT }),
      })
    );
    const post = (body: unknown) =>
      app.request(`/api/workspaces/${workspaceId}/inbox/conversations/${conversationId}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const note = await post({
      clientMessageId: randomUUID(),
      text: 'Use {{1}} and {% x %}',
      isPrivate: true,
    });
    expect(note.status).toBe(201);
    const provider = await post({ clientMessageId: randomUUID(), text: 'Hi {{1}}' });
    expect(provider.status).toBe(422);
    expect((await provider.json()).error.code).toBe('validation_failed');
    expect(await db.select().from(inboxOutbox)).toHaveLength(0);
  });

  it('answers 503 through the mounted router', async () => {
    const { db, workspaceId, memberId, userId, conversationId } = await fixture();
    const app = new Hono().route(
      '/',
      createInboxRoutes({
        db,
        outbound: createOutbound(false),
        getSessionUser: async () => ({ id: userId, name: 'Seller', role: 'user' }),
        findMembership: async () => ({ memberId, role: WorkspaceRole.AGENT }),
      })
    );
    const response = await app.request(
      `/api/workspaces/${workspaceId}/inbox/conversations/${conversationId}/messages`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ clientMessageId: randomUUID(), text: 'Hello' }),
      }
    );
    expect(response.status).toBe(503);
    expect((await response.json()).error.code).toBe('service_unavailable');
    expect(await db.select().from(inboxOutbox)).toHaveLength(0);
  });
});

describe('Outbound HTTP', () => {
  it('accepts, replays, refuses other tenants and retries through the mounted router', async () => {
    const { deps, provider, db, workspaceId, memberId, userId, conversationId } = await fixture();
    const other = await inboxTenant(db);
    const members: Record<string, string> = {
      [workspaceId]: memberId,
      [other.workspaceId]: other.memberId,
    };
    const app = new Hono().route(
      '/',
      createInboxRoutes({
        db,
        outbound: createOutbound(true),
        getSessionUser: async () => ({ id: userId, name: 'Seller', role: 'user' }),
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
      'isPrivate',
      'partialDelivery',
      'retryEligible',
      'sendAbandoned',
    ]);
    expect(body.isPrivate).toBe(false);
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
    expect(await note.json()).toMatchObject({
      isPrivate: true,
      deliveryStatus: null,
      retryEligible: false,
    });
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
      const timelineValue = (
        await timeline(workspaceId, db, actingAs(memberId), conversationId)
      ).items.find((item) => 'message' in item && item.message.id === message.id);
      const replay = await sendMessage(workspaceId, db, text(content, clientMessageId));
      const attempt = await retryMessage(workspaceId, db, {
        conversationId,
        messageId: message.id,
        ...actingAs(memberId),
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
    const item = (await timeline(workspaceId, db, actingAs(memberId), conversationId)).items.find(
      (entry) => 'message' in entry && entry.message.id === message.id
    );
    expect(item).toMatchObject({ retryEligible: false, message: { sendAbandoned: true } });
  });
});
