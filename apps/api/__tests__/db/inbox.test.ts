import { randomUUID } from 'node:crypto';
import { InboxTab } from '@repo/contracts';
import { eq } from 'drizzle-orm';
import {
  inboxChannelCredentials,
  inboxOutbox,
  inboxChannels,
  inboxContacts,
  inboxWebhookEvents,
  whatsappTemplates,
  inboxConversations,
} from '@repo/database';
import { command } from '../../src/modules/inbox/commands';
import { receiveReceipt, receive, send, delivery } from '../../src/modules/inbox/messages';
import { list, timeline } from '../../src/modules/inbox/queries';
import { disconnect } from '../../src/modules/inbox/repository';
import { inboxTenant, actingAs } from '../utils/inboxFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

describe('Inbox transactions', () => {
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
  // Create a single unread conversation for a new tenant.
  async function seed() {
    const { db } = test;
    const tenant = await inboxTenant(db);
    const receipt = {
      channelId: tenant.channelId,
      providerMessageId: 'first',
      kind: 'text',
      origin: 'customer',
      content: 'Hello',
      identityRef: '919999999999',
      providerCreatedAt: new Date(Date.now() - 1000),
    } as const;
    const first = await receive(tenant.workspaceId, db, receipt);
    if (first.status !== 'inserted') throw new Error('Fixture failed');
    return { ...tenant, db, receipt, conversationId: first.conversationId };
  }
  it('isolates references, commands and reads across two tenants', async () => {
    const { db, channelId, conversationId, receipt } = await seed();
    const { workspaceId, memberId } = await inboxTenant(db);
    await expect(receive(workspaceId, db, receipt)).rejects.toThrow('not_found');
    await expect(
      command(workspaceId, db, memberId, conversationId, 'resolve', undefined, {
        actorUserId: actingAs(memberId).actorUserId,
        permissions: actingAs(memberId).permissions,
      })
    ).rejects.toThrow('not_found');
    await expect(timeline(workspaceId, db, actingAs(memberId), conversationId)).rejects.toThrow(
      'not_found'
    );
    await expect(
      db
        .insert(inboxChannelCredentials)
        .values({ workspaceId, channelId, keyId: 'fixture', accessTokenEnc: 'fixture' })
    ).rejects.toThrow();
    expect((await list(workspaceId, db, actingAs(memberId))).items).toHaveLength(0);
  });
  it('deduplicates concurrent phone echoes without changing the reply window', async () => {
    const { workspaceId, memberId, receipt, db } = await seed();
    const echo = {
      ...receipt,
      origin: 'native_echo',
      providerMessageId: 'echo',
      providerCreatedAt: new Date(),
    } as const;
    const results = await Promise.all([
      receive(workspaceId, db, echo),
      receive(workspaceId, db, echo),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['duplicate', 'inserted']);
    const result = await list(workspaceId, db, actingAs(memberId));
    expect(result.counts).toMatchObject({ needsAction: 0, unread: 1 });
    expect(result.items[0]?.conversation.lastIncomingAt).toEqual(receipt.providerCreatedAt);
  });
  it('keeps newer customer messages actionable when an older echo arrives late', async () => {
    const { workspaceId, memberId, receipt, db } = await seed();
    await receive(workspaceId, db, {
      ...receipt,
      origin: 'native_echo',
      providerMessageId: 'old',
      providerCreatedAt: new Date(1),
    });
    expect((await list(workspaceId, db, actingAs(memberId))).counts?.needsAction).toBe(1);
  });
  it('surfaces delayed customer messages even after a newer echo was processed', async () => {
    const { workspaceId, db, memberId, receipt } = await seed();
    await receive(workspaceId, db, {
      ...receipt,
      origin: 'native_echo',
      providerMessageId: 'reply',
      providerCreatedAt: new Date(),
    });
    await receive(workspaceId, db, {
      ...receipt,
      providerMessageId: 'late',
      providerCreatedAt: new Date(1),
    });
    expect((await list(workspaceId, db, actingAs(memberId))).counts?.needsAction).toBe(1);
  });
  it('preserves forced unread on arrival and clears it on explicit read', async () => {
    const { workspaceId, memberId, conversationId, db } = await seed();
    const { actorUserId, permissions } = actingAs(memberId);
    await command(workspaceId, db, memberId, conversationId, 'unread', undefined, {
      actorUserId,
      permissions,
    });
    await command(workspaceId, db, memberId, conversationId, 'arrival', undefined, {
      actorUserId,
      permissions,
    });
    expect((await list(workspaceId, db, actingAs(memberId))).counts?.unread).toBe(1);
    await command(workspaceId, db, memberId, conversationId, 'read', undefined, {
      actorUserId,
      permissions,
    });
    expect((await list(workspaceId, db, actingAs(memberId))).counts?.unread).toBe(0);
  });
  it('queues once, clears waiting on acceptance and replays after disconnect', async () => {
    const { workspaceId, memberId, conversationId, channelId, db } = await seed();
    const input = {
      ...actingAs(memberId),
      conversationId,
      kind: 'text',
      content: 'Reply',
      clientMessageId: randomUUID(),
      isPrivate: false,
    } as const;
    const [a, b] = await Promise.all([send(workspaceId, db, input), send(workspaceId, db, input)]);
    expect(a.id).toBe(b.id);
    expect(await db.select().from(inboxOutbox)).toHaveLength(1);
    await delivery(workspaceId, db, a.id, 'sent', 'sent-id');
    await disconnect(workspaceId, db, channelId);
    expect((await send(workspaceId, db, input)).deliveryStatus).toBe('sent');
    await expect(send(workspaceId, db, { ...input, content: 'Other' })).rejects.toThrow(
      'idempotency_conflict'
    );
    expect((await list(workspaceId, db, actingAs(memberId))).counts?.needsAction).toBe(0);
  });

  it('filters by the shared Needs Action tab and keeps workspace counts independent', async () => {
    const { workspaceId, db, memberId, conversationId } = await seed();
    const filtered = () =>
      list(workspaceId, db, actingAs(memberId), { tab: InboxTab.NEEDS_ACTION });
    expect((await filtered()).items).toHaveLength(1);
    await command(workspaceId, db, memberId, conversationId, 'resolve', undefined, {
      actorUserId: actingAs(memberId).actorUserId,
      permissions: actingAs(memberId).permissions,
    });
    expect(await filtered()).toMatchObject({
      items: [],
      counts: { all: 1, needsAction: 0, resolved: 1 },
    });
  });

  it('caps unread and needs action at 100 even on a filtered page', async () => {
    const { workspaceId, db, memberId, channelId } = await seed();
    const contacts = await db
      .insert(inboxContacts)
      .values(
        Array.from({ length: 202 }, (_, i) => ({
          workspaceId,
          channelId,
          identityRef: String(919000000000 + i),
        }))
      )
      .returning();
    await db.insert(inboxConversations).values(
      contacts.map(({ id }, i) => ({
        workspaceId,
        channelId,
        contactId: id,
        sortAt: new Date(),
        lastIncomingAt: new Date(),
        status: i < 101 ? ('resolved' as const) : ('open' as const),
        needsActionManual: i >= 101,
        needsAction: i >= 101,
        needsActionReason: i >= 101 ? ('manual' as const) : null,
      }))
    );
    const page = await list(workspaceId, db, actingAs(memberId), {
      tab: InboxTab.RESOLVED,
      limit: 1,
    });
    expect(page.counts).toEqual({ all: 203, unread: 100, needsAction: 100, resolved: 101 });
  });

  it.each(['connecting', 'reauthorization_required', 'error'] as const)(
    'receives while %s but blocks dispatch',
    async (status) => {
      const { workspaceId, db, channelId, memberId, conversationId, receipt } = await seed();
      await db.update(inboxChannels).set({ status }).where(eq(inboxChannels.id, channelId));
      expect(
        (await receive(workspaceId, db, { ...receipt, providerMessageId: 'second' })).status
      ).toBe('inserted');
      await expect(
        send(workspaceId, db, {
          conversationId,
          ...actingAs(memberId),
          clientMessageId: randomUUID(),
          kind: 'text',
          isPrivate: false,
          content: 'Hi',
        })
      ).rejects.toThrow('channel_disconnected');
    }
  );
  it('rolls back incomplete receipts and completes all cards together', async () => {
    const { workspaceId, db, channelId, memberId, conversationId, receipt } = await seed();
    await db.update(inboxChannels).set({ status: 'error' }).where(eq(inboxChannels.id, channelId));
    const [event] = await db
      .insert(inboxWebhookEvents)
      .values({
        workspaceId,
        channelId,
        source: 'whatsapp',
        eventType: 'inbound_message',
        providerEventRef: 'cards',
        idempotencyKey: 'cards',
        status: 'processing',
      })
      .returning();
    const card = { ...receipt, kind: 'contact_card', providerMessageId: 'cards' } as const;
    await expect(
      receiveReceipt(workspaceId, db, event!.id, [card, { ...card, providerPartIndex: 3 }])
    ).rejects.toThrow('invalid_receipt');
    expect(
      (await timeline(workspaceId, db, actingAs(memberId), conversationId)).items
    ).toHaveLength(1);
    expect(
      (await receiveReceipt(workspaceId, db, event!.id, [card, card])).map((r) => r.status)
    ).toEqual(['inserted', 'inserted']);
    expect((await db.select().from(inboxWebhookEvents))[0]?.status).toBe('done');
  });
  it('restores the intervening customer preview and search after merging duplicate echoes', async () => {
    const { workspaceId, db, memberId, conversationId, receipt } = await seed();
    const seller = await send(workspaceId, db, {
      conversationId,
      ...actingAs(memberId),
      clientMessageId: randomUUID(),
      kind: 'text',
      isPrivate: false,
      content: 'selleralpha',
    });
    await receive(workspaceId, db, {
      ...receipt,
      providerMessageId: 'b',
      kind: 'media',
      content: 'Customer Beta',
      providerCreatedAt: new Date(),
    });
    const echo = {
      ...receipt,
      origin: 'native_echo',
      providerMessageId: 'a',
      content: seller.content,
      providerCreatedAt: new Date(),
    } as const;
    await Promise.all([receive(workspaceId, db, echo), receive(workspaceId, db, echo)]);
    const before = (await list(workspaceId, db, actingAs(memberId))).items[0]!.conversation;
    expect(before.lastMessagePreview).toBe('selleralpha');
    await delivery(workspaceId, db, seller.id, 'sent', 'a');
    await delivery(workspaceId, db, seller.id, 'sent', 'a');
    expect(await receive(workspaceId, db, echo)).toEqual({ status: 'duplicate', id: seller.id });
    const history = await timeline(workspaceId, db, actingAs(memberId), conversationId);
    expect(history.items).toMatchObject([
      { message: { origin: 'customer', content: 'Customer Beta' } },
      { message: { id: seller.id, origin: 'seller', deliveryStatus: 'sent' } },
      { message: { content: 'Hello' } },
    ]);
    const result = await list(workspaceId, db, actingAs(memberId));
    expect(result.items[0]?.conversation).toMatchObject({
      lastMessagePreview: 'Customer Beta',
      lastMessageDirection: 'incoming',
      lastMessageKind: 'media',
      lastHumanReplySeq: seller.seq,
      needsAction: true,
      sortAt: before.sortAt,
      version: before.version + 1,
    });
    expect((await list(workspaceId, db, actingAs(memberId), { q: 'beta' })).items).toHaveLength(1);
    expect(
      (await list(workspaceId, db, actingAs(memberId), { q: 'selleralpha' })).items
    ).toHaveLength(0);
  });
  it('merges an early echo into the original seller send and offers a late-failure retry that needs the original request', async () => {
    const { workspaceId, db, memberId, conversationId, receipt } = await seed();
    const msg = await send(workspaceId, db, {
      conversationId,
      ...actingAs(memberId),
      clientMessageId: randomUUID(),
      kind: 'text',
      isPrivate: false,
      content: 'Hi',
    });
    const echo = {
      ...receipt,
      providerMessageId: 'echo',
      origin: 'native_echo',
      content: 'Hi',
    } as const;
    await receive(workspaceId, db, echo);
    await delivery(workspaceId, db, msg.id, 'sent', 'echo');
    expect(await receive(workspaceId, db, echo)).toEqual({ status: 'duplicate', id: msg.id });
    await delivery(workspaceId, db, msg.id, 'failed', 'echo');
    const { items } = await timeline(workspaceId, db, actingAs(memberId), conversationId);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      message: { id: msg.id, origin: 'seller' },
      retryEligible: true,
    });
  });
  it('rechecks the current reply window on failed sends', async () => {
    const { workspaceId, db, memberId, conversationId } = await seed();
    const msg = await send(workspaceId, db, {
      conversationId,
      ...actingAs(memberId),
      clientMessageId: randomUUID(),
      kind: 'text',
      isPrivate: false,
      content: 'Hi',
    });
    await delivery(workspaceId, db, msg.id, 'failed', 'failure');
    const latest = async () =>
      (await timeline(workspaceId, db, actingAs(memberId), conversationId)).items[0];
    expect(await latest()).toMatchObject({ retryEligible: true });
    await db
      .update(inboxConversations)
      .set({ lastIncomingAt: new Date(0) })
      .where(eq(inboxConversations.id, conversationId));
    expect(await latest()).toMatchObject({ retryEligible: false });
  });
  it('keeps an accepted template label when an older send absorbs its late echo', async () => {
    const { workspaceId, db, channelId, memberId, conversationId, receipt } = await seed();
    const older = await send(workspaceId, db, {
      conversationId,
      ...actingAs(memberId),
      clientMessageId: randomUUID(),
      kind: 'text',
      content: 'Older',
      isPrivate: false,
    });
    const template = { name: 'welcome', language: 'en' };
    await db.insert(whatsappTemplates).values({
      ...template,
      workspaceId,
      channelId,
      status: 'APPROVED',
      components: [{ type: 'BODY', text: 'Welcome' }],
      lastSyncedAt: new Date(),
    });
    const newer = await send(workspaceId, db, {
      ...template,
      conversationId,
      ...actingAs(memberId),
      clientMessageId: randomUUID(),
      kind: 'template',
      content: '',
      isPrivate: false,
    });
    await delivery(workspaceId, db, newer.id, 'sent', 'newer');
    await receive(workspaceId, db, {
      ...receipt,
      origin: 'native_echo',
      providerMessageId: 'older',
      content: 'Older',
    });
    await delivery(workspaceId, db, older.id, 'sent', 'older');
    expect((await db.select().from(inboxOutbox)).map((row) => row.requestPayload)).toEqual([
      null,
      null,
    ]);
    expect(
      (await list(workspaceId, db, actingAs(memberId))).items[0]?.conversation.lastMessagePreview
    ).toBe('Template: welcome');
    expect((await list(workspaceId, db, actingAs(memberId), { q: 'welcome' })).items).toHaveLength(
      1
    );
  });

  it('validates approved templates before queueing and hashes their parameters', async () => {
    const { workspaceId, db, channelId, memberId, conversationId } = await seed();
    const input = {
      conversationId,
      ...actingAs(memberId),
      clientMessageId: randomUUID(),
      kind: 'template',
      isPrivate: false,
      content: '',
      name: 'welcome',
      language: 'en',
    } as const;
    await db.insert(whatsappTemplates).values({
      workspaceId,
      channelId,
      name: 'welcome',
      language: 'en',
      status: 'APPROVED',
      components: [{ type: 'BODY', text: 'Hello {{1}}' }],
      lastSyncedAt: new Date(),
    });
    await expect(send(workspaceId, db, input)).rejects.toThrow('template_params_invalid');
    await send(workspaceId, db, { ...input, params: ['Alex'] });
    expect((await db.select().from(inboxOutbox))[0]?.requestPayload).toMatchObject({
      params: ['Alex'],
    });
    await expect(send(workspaceId, db, { ...input, params: ['Sam'] })).rejects.toThrow(
      'idempotency_conflict'
    );
  });
});
