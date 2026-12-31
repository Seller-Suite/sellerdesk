import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import {
  inboxChannels,
  inboxMessages,
  inboxWebhookEvents as receipts,
  inboxContactAliases,
} from '@repo/database';
import { metaWebhook } from '../../src/webhooks/metaWebhook';
import { claim, drainOne } from '../../src/modules/inbox/loops/webhookDrain';
import { send, delivery, receiveReceipt } from '../../src/modules/inbox/messages';
import { createOutbound } from '../../src/modules/inbox/outbound';
import { list, timeline } from '../../src/modules/inbox/queries';
import { inboxTenant, actingAs } from '../utils/inboxFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';
import { envelope, MESSAGE, PROVIDER, signed } from '../utils/webhookFixtures';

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

// Exercise the public webhook through the same mounted Hono router used in production.
async function fixture() {
  const { db } = test;
  const tenant = await inboxTenant(db);
  const [channel] = await db
    .select()
    .from(inboxChannels)
    .where(eq(inboxChannels.id, tenant.channelId));
  const route = channel!.providerIdentityRef;
  const router = metaWebhook({ db, provider: PROVIDER });
  const post = (value: object, field = 'messages', identity = route) =>
    router.request('/whatsapp', signed(envelope(identity, value, field)));
  return { ...tenant, db, post };
}
it('routes only by channel, reclaims an expired lease once and projects one unread item on replay', async () => {
  const { workspaceId, db, memberId, post } = await fixture();
  const other = await inboxTenant(db);
  const value = { messages: [MESSAGE], workspaceId: other.workspaceId };
  expect((await post(value, 'messages', 'unknown')).status).toBe(200);
  expect(await db.select().from(receipts)).toHaveLength(0);
  expect((await post(value)).status).toBe(200);
  expect((await post(value)).status).toBe(200);
  const rows = await db.select().from(receipts);
  expect(rows).toHaveLength(1);
  expect(JSON.stringify(rows)).not.toContain('canary');
  expect(await db.select().from(inboxMessages)).toHaveLength(0);
  expect(await claim(db)).toBeDefined();
  expect(await drainOne(db)).toBe(false);
  await db.update(receipts).set({ lockedUntil: new Date(0) });
  expect((await Promise.all([drainOne(db), drainOne(db)])).sort()).toEqual([false, true]);
  await post(value);
  expect(await drainOne(db)).toBe(false);
  const result = await list(workspaceId, db, actingAs(memberId));
  expect(result.counts?.unread).toBe(1);
  expect(result.items).toHaveLength(1);
  expect(
    (await timeline(workspaceId, db, actingAs(memberId), result.items[0]!.conversation.id)).items
  ).toHaveLength(1);
  expect((await list(other.workspaceId, db, actingAs(other.memberId))).items).toHaveLength(0);
  expect(await db.select().from(inboxContactAliases)).toHaveLength(1);
  expect(await db.select().from(receipts)).toMatchObject([
    { status: 'done', payloadRedacted: null },
  ]);
});
it('holds an early status, applies it after correlation and ignores late failure', async () => {
  const { workspaceId, db, memberId, post } = await fixture();
  await post({ statuses: [{ id: 'out', status: 'read' }] });
  await drainOne(db);
  expect(await db.select().from(receipts)).toMatchObject([
    { status: 'failed', lastErrorCode: 'status_held' },
  ]);
  await post({ messages: [MESSAGE] });
  await drainOne(db);
  const conversationId = (await list(workspaceId, db, actingAs(memberId))).items[0]!.conversation
    .id;
  const msg = await send(workspaceId, db, {
    conversationId,
    ...actingAs(memberId),
    clientMessageId: randomUUID(),
    kind: 'text',
    isPrivate: false,
    content: 'local',
  });
  await delivery(workspaceId, db, msg.id, 'sent', 'out');
  await db
    .update(receipts)
    .set({ nextAttemptAt: new Date(0) })
    .where(eq(receipts.status, 'failed'));
  await drainOne(db);
  await post({
    statuses: [{ id: 'out', status: 'failed', errors: [{ code: 123, title: 'canary' }] }],
  });
  await drainOne(db);
  expect(await db.select().from(inboxMessages).where(eq(inboxMessages.id, msg.id))).toMatchObject([
    { deliveryStatus: 'read', providerErrorCode: null },
  ]);
});
it('resolves a late receipt of an earlier attempt after a retry cleared the message id', async () => {
  const { workspaceId, db, memberId, post } = await fixture();
  await post({ messages: [MESSAGE] });
  await drainOne(db);
  const conversationId = (await list(workspaceId, db, actingAs(memberId))).items[0]!.conversation
    .id;
  const msg = await send(workspaceId, db, {
    conversationId,
    ...actingAs(memberId),
    clientMessageId: randomUUID(),
    kind: 'text',
    isPrivate: false,
    content: 'local',
  });
  await delivery(workspaceId, db, msg.id, 'sent', 'first');
  await delivery(workspaceId, db, msg.id, 'failed', 'first', 'late');
  await createOutbound(true).retryMessage(workspaceId, db, {
    conversationId,
    messageId: msg.id,
    ...actingAs(memberId),
    acknowledgeDuplicate: false,
    content: { kind: 'text', content: 'local' },
  });
  await post({ statuses: [{ id: 'first', status: 'delivered' }] });
  await drainOne(db);
  expect(
    await db.select().from(receipts).where(eq(receipts.eventType, 'message_status'))
  ).toMatchObject([{ status: 'done' }]);
  expect(await db.select().from(inboxMessages).where(eq(inboxMessages.id, msg.id))).toMatchObject([
    { deliveryStatus: 'delivered', providerMessageId: 'first' },
  ]);
  await post({ statuses: [{ id: 'unknown', status: 'delivered' }] });
  await drainOne(db);
  expect(await db.select().from(receipts).where(eq(receipts.status, 'failed'))).toMatchObject([
    { lastErrorCode: 'status_held' },
  ]);
});
it('commits multipart cards, handles native echoes and parks poison', async () => {
  const { db, post } = await fixture();
  await post({ messages: [{ ...MESSAGE, type: 'contacts', contacts: [{}, {}] }] });
  await drainOne(db);
  await post(
    { message_echoes: [{ ...MESSAGE, id: 'echo', to: MESSAGE.from }] },
    'smb_message_echoes'
  );
  await drainOne(db);
  expect(await db.select().from(inboxMessages).orderBy(inboxMessages.seq)).toMatchObject([
    { providerPartIndex: 0 },
    { providerPartIndex: 1 },
    { origin: 'native_echo' },
  ]);
  await post({ messages: [{ ...MESSAGE, id: 'poison' }] });
  await db
    .update(receipts)
    .set({ payloadRedacted: {}, attempts: 5 })
    .where(eq(receipts.status, 'pending'));
  await drainOne(db);
  expect(await db.select().from(receipts).where(eq(receipts.status, 'dead'))).toHaveLength(1);
});

it('rejects a malformed item before committing any siblings in a signed batch', async () => {
  const { db, post } = await fixture();
  expect((await post({ messages: [MESSAGE, { type: 'text' }] })).status).toBe(400);
  expect(await db.select().from(receipts)).toHaveLength(0);
});

it('fences expired and superseded attempts before inserting any message', async () => {
  const { db, post, workspaceId, channelId } = await fixture();
  expect((await post({ messages: [MESSAGE] })).status).toBe(200);
  const original = await claim(db);
  if (!original) throw new Error('Expected a receipt');
  const parts = [
    {
      channelId,
      providerMessageId: MESSAGE.id,
      identityRef: MESSAGE.from,
      origin: 'customer',
      kind: 'text',
      content: MESSAGE.text.body,
    },
  ] as const;
  // Retry the same work with the original fencing token in both lease states.
  const stale = () => receiveReceipt(workspaceId, db, original.id, [...parts], original.attempts);
  await db
    .update(receipts)
    .set({ lockedUntil: new Date(0) })
    .where(eq(receipts.id, original.id));
  await expect(stale()).rejects.toThrow('invalid_receipt');
  expect(await db.select().from(inboxMessages)).toHaveLength(0);
  const replacement = await claim(db);
  expect(replacement).toMatchObject({
    id: original.id,
    attempts: original.attempts + 1,
    status: 'processing',
  });
  await expect(stale()).rejects.toThrow('invalid_receipt');
  expect(await db.select().from(inboxMessages)).toHaveLength(0);
  expect(await db.select().from(receipts)).toEqual([replacement]);
  await receiveReceipt(workspaceId, db, original.id, [...parts], replacement!.attempts);
  expect(await db.select().from(inboxMessages)).toHaveLength(1);
});
