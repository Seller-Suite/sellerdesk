import { randomUUID } from 'node:crypto';
import { inboxChannelCredentials, inboxOutbox } from '@repo/database';
import { command } from '../../src/modules/inbox/commands';
import { receive, send, delivery } from '../../src/modules/inbox/messages';
import { list, timeline } from '../../src/modules/inbox/queries';
import { disconnect } from '../../src/modules/inbox/repository';
import { inboxTenant } from '../utils/inboxFixtures';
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
    await expect(command(workspaceId, db, memberId, conversationId, 'resolve')).rejects.toThrow(
      'not_found'
    );
    await expect(timeline(workspaceId, db, memberId, conversationId)).rejects.toThrow('not_found');
    await expect(
      db
        .insert(inboxChannelCredentials)
        .values({ workspaceId, channelId, keyId: 'fixture', accessTokenEnc: 'fixture' })
    ).rejects.toThrow();
    expect((await list(workspaceId, db, memberId)).items).toHaveLength(0);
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
    const result = await list(workspaceId, db, memberId);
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
    expect((await list(workspaceId, db, memberId)).counts?.needsAction).toBe(1);
  });
  it('preserves forced unread on arrival and clears it on explicit read', async () => {
    const { workspaceId, memberId, conversationId, db } = await seed();
    await command(workspaceId, db, memberId, conversationId, 'unread');
    await command(workspaceId, db, memberId, conversationId, 'arrival');
    expect((await list(workspaceId, db, memberId)).counts?.unread).toBe(1);
    await command(workspaceId, db, memberId, conversationId, 'read');
    expect((await list(workspaceId, db, memberId)).counts?.unread).toBe(0);
  });
  it('queues once, clears waiting on acceptance and replays after disconnect', async () => {
    const { workspaceId, memberId, conversationId, channelId, db } = await seed();
    const input = {
      memberId,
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
    expect((await list(workspaceId, db, memberId)).counts?.needsAction).toBe(0);
  });
});
