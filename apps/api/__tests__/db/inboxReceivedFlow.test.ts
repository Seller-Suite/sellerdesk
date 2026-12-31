import { eq } from 'drizzle-orm';
import { WorkspaceRole } from '@repo/contracts';
import { inboxChannels, inboxMessages, inboxWebhookEvents as receipts } from '@repo/database';
import { Hono } from 'hono';
import { drainOne } from '../../src/modules/inbox/loops/webhookDrain';
import { createOutbound } from '../../src/modules/inbox/outbound';
import { createInboxRoutes } from '../../src/modules/inbox/routes';
import { metaWebhook } from '../../src/webhooks/metaWebhook';
import { inboxTenant } from '../utils/inboxFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';
import { envelope, MESSAGE, PROVIDER, signed } from '../utils/webhookFixtures';

const USER_HEADER = 'x-test-user';
const SECOND_MESSAGE = { ...MESSAGE, id: 'incoming-2', text: { body: 'Second synthetic hello' } };
// Provider-only values the public API must never echo back to a seller's client.
const PROVIDER_ONLY_VALUES = ['canary', 'alias', 'incoming-2', 'providerMessageId', 'from_user_id'];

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

// Mount the receiver and the inbox reads exactly as app.ts does, with a header-selected synthetic session.
async function fixture() {
  const { db } = test;
  const seller = await inboxTenant(db);
  const other = await inboxTenant(db);
  const members = new Map([
    [`${seller.workspaceId}:${seller.userId}`, seller.memberId],
    [`${other.workspaceId}:${other.userId}`, other.memberId],
  ]);
  const inbox = createInboxRoutes({
    db,
    outbound: createOutbound(false),
    getSessionUser: async (headers) => {
      const id = headers.get(USER_HEADER);
      return id ? { id, name: 'Seller', role: 'user' } : null;
    },
    findMembership: async (workspaceId, userId) => {
      const memberId = members.get(`${workspaceId}:${userId}`);
      return memberId ? { memberId, role: WorkspaceRole.AGENT } : null;
    },
  });
  const [channel] = await db
    .select()
    .from(inboxChannels)
    .where(eq(inboxChannels.id, seller.channelId));
  const route = channel!.providerIdentityRef;
  const app = new Hono()
    .route('/webhooks/meta', metaWebhook({ db, provider: PROVIDER }))
    .route('/', inbox);
  const receive = (value: object) =>
    app.request('/webhooks/meta/whatsapp', signed(envelope(route, value)));
  const drainAll = async () => {
    while (await drainOne(db));
  };
  const get = (userId: string | null, path: string) =>
    app.request(path, { headers: userId ? { [USER_HEADER]: userId } : {} });
  const post = (userId: string, path: string, body: unknown) =>
    app.request(path, {
      method: 'POST',
      headers: { [USER_HEADER]: userId, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const base = (workspaceId: string) => `/api/workspaces/${workspaceId}/inbox`;
  return { db, seller, other, app, receive, drainAll, get, post, base };
}

it('carries a signed synthetic message to the seller inbox once, privately and only for its workspace', async () => {
  const { db, seller, other, app, receive, drainAll, get, post, base } = await fixture();
  const sellerBase = base(seller.workspaceId);

  // The receiver verifies the signature over the raw bytes; a forged one leaves nothing behind.
  const forged = await app.request('/webhooks/meta/whatsapp', {
    method: 'POST',
    body: envelope('unused', { messages: [MESSAGE] }),
    headers: { 'x-hub-signature-256': 'sha256=' + '0'.repeat(64) },
  });
  expect(forged.status).toBe(401);
  expect(await db.select().from(receipts)).toHaveLength(0);

  // A receipt is durable before any message exists, and a retried delivery adds nothing.
  expect((await receive({ messages: [MESSAGE] })).status).toBe(200);
  expect((await receive({ messages: [MESSAGE] })).status).toBe(200);
  expect(await db.select().from(receipts)).toHaveLength(1);
  expect(await db.select().from(inboxMessages)).toHaveLength(0);
  const beforeDrain = await (await get(seller.userId, `${sellerBase}/conversations`)).json();
  expect(beforeDrain.items).toEqual([]);

  await drainAll();
  expect(await db.select().from(inboxMessages)).toHaveLength(1);

  // The seller sees one unread conversation bound to their own workspace's channel.
  expect((await get(null, `${sellerBase}/conversations`)).status).toBe(401);
  const listResponse = await get(seller.userId, `${sellerBase}/conversations?tab=unread`);
  expect(listResponse.headers.get('cache-control')).toContain('private');
  const list = await listResponse.json();
  expect(list.counts).toMatchObject({ all: 1, unread: 1, needsAction: 1, resolved: 0 });
  expect(list.items).toHaveLength(1);
  expect(list.items[0]).toMatchObject({
    channelId: seller.channelId,
    channelType: 'whatsapp',
    unreadCount: 1,
    lastMessagePreview: 'Hello',
    lastMessageDirection: 'incoming',
    status: 'open',
  });
  const conversationId: string = list.items[0].id;
  const thread = `${sellerBase}/conversations/${conversationId}`;

  const detail = await (await get(seller.userId, thread)).json();
  expect(detail).toMatchObject({
    id: conversationId,
    forcedUnread: false,
    window: { state: 'open' },
  });
  const timeline = await (await get(seller.userId, `${thread}/timeline`)).json();
  expect(timeline.items).toHaveLength(1);
  expect(timeline.items[0]).toMatchObject({
    kind: 'message',
    message: { content: 'Hello', direction: 'incoming', origin: 'customer', isPrivate: false },
  });

  // No provider token, alias, provider message id or internal sequence leaves the API.
  const everything = JSON.stringify([beforeDrain, list, detail, timeline]);
  for (const value of PROVIDER_ONLY_VALUES) expect(everything).not.toContain(value);
  expect(everything).not.toMatch(/"seq"|lastReadSeq|lastIncomingSeq|searchText/);

  // Another workspace's member, and the same member outside their workspace, learn nothing.
  const otherBase = base(other.workspaceId);
  const otherList = await (await get(other.userId, `${otherBase}/conversations`)).json();
  expect(otherList.items).toEqual([]);
  expect(otherList.counts).toMatchObject({ all: 0, unread: 0 });
  expect((await get(other.userId, `${otherBase}/conversations/${conversationId}`)).status).toBe(
    404
  );
  expect((await get(other.userId, `${sellerBase}/conversations`)).status).toBe(404);
  expect((await get(other.userId, `${thread}/timeline`)).status).toBe(404);
  expect(
    (
      await post(other.userId, `${thread}/read`, {
        source: 'open',
        throughMessageId: timeline.items[0].message.id,
      })
    ).status
  ).toBe(404);

  // Opening the conversation clears the badge; replaying the same delivery cannot bring it back.
  const read = await post(seller.userId, `${thread}/read`, {
    source: 'open',
    throughMessageId: timeline.items[0].message.id,
  });
  expect(read.status).toBe(200);
  await receive({ messages: [MESSAGE] });
  await drainAll();
  const afterRead = await (await get(seller.userId, `${sellerBase}/conversations`)).json();
  expect(afterRead.counts).toMatchObject({ all: 1, unread: 0 });
  expect(afterRead.items[0].unreadCount).toBe(0);
  expect(await db.select().from(inboxMessages)).toHaveLength(1);

  // A genuinely new message arrives and a refresh shows it unread again, newest first.
  await receive({ messages: [SECOND_MESSAGE] });
  await drainAll();
  const refreshed = await (
    await get(seller.userId, `${sellerBase}/conversations?tab=unread`)
  ).json();
  expect(refreshed.counts.unread).toBe(1);
  expect(refreshed.items[0]).toMatchObject({
    id: conversationId,
    unreadCount: 1,
    lastMessagePreview: 'Second synthetic hello',
  });
  const refreshedTimeline = await (await get(seller.userId, `${thread}/timeline`)).json();
  expect(JSON.stringify([refreshed, refreshedTimeline])).not.toContain('incoming-2');
  expect(
    refreshedTimeline.items.map((item: { message: { content: string } }) => item.message.content)
  ).toEqual(['Second synthetic hello', 'Hello']);
});
