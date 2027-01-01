import { WorkspaceRole } from '@repo/contracts';
import {
  inboxChannels,
  inboxContacts,
  inboxMessages,
  inboxOutbox,
  inboxWebhookEvents as receipts,
  type Database,
} from '@repo/database';
import { eq, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { receiveReceipt } from '../../src/modules/inbox/messages';
import { createOutbound } from '../../src/modules/inbox/outbound';
import { EVENT } from '../../src/modules/inbox/provider/providerEvents';
import { createInboxRoutes } from '../../src/modules/inbox/routes';
import { verifyAndMapInstagramReceipts } from '../../src/modules/integrations/metaNative/instagram/instagramReceiptMapper';
import type { InstagramReceiptRow } from '../../src/modules/integrations/metaNative/instagram/types';
import { inboxTenant } from '../utils/inboxFixtures';
import {
  IG_ACCOUNT,
  IG_CUSTOMER,
  IG_OTHER_ACCOUNT,
  IG_SECRET,
  channelRoute,
  echo,
  envelope,
  incoming,
  signedBytes,
} from '../utils/instagramFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

// Synthetic only: the Instagram webhook route still returns 503 and the drain only claims
// WhatsApp rows. Seed a claimed row explicitly to exercise the existing receipt transaction,
// projection and mounted read API without enabling, mocking or replacing those live gates.
async function seedClaim(db: Database, row: InstagramReceiptRow) {
  const [claim] = await db
    .insert(receipts)
    .values({
      ...row,
      status: 'processing',
      attempts: 1,
      lockedUntil: sql`clock_timestamp()+interval '60 seconds'`,
    })
    .onConflictDoNothing()
    .returning();
  return claim;
}

// Translate the normalized event through the same public receipt transaction used by the
// existing drain. The test does not implement Instagram ingestion, claiming or dispatch.
function projectClaim(db: Database, row: typeof receipts.$inferSelect, attempt = row.attempts) {
  const { payload } = EVENT.parse({
    route: row.channelId,
    ref: row.providerEventRef,
    payload: row.payloadRedacted,
  });
  if (payload.type === 'message_status') throw new Error('Expected a synthetic text event');
  return receiveReceipt(
    row.workspaceId,
    db,
    row.id,
    payload.parts.map((part) => ({
      ...part,
      channelId: row.channelId,
      providerMessageId: row.providerEventRef,
      identityRef: payload.identityRef,
      aliases: payload.aliases,
      origin: payload.type === 'echo_message' ? 'native_echo' : 'customer',
      providerCreatedAt: payload.timestamp ? new Date(payload.timestamp) : undefined,
    })),
    attempt
  );
}

describe('synthetic Instagram receipt projection and authorized readback', () => {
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

  it('projects signed text and native echo once, without treating Instagram identity as a phone or leaking across tenants', async () => {
    const { db } = test;
    const seller = await inboxTenant(db);
    const other = await inboxTenant(db);
    await db
      .update(inboxChannels)
      .set({ type: 'instagram', providerIdentityRef: IG_ACCOUNT, isCoexistence: false })
      .where(eq(inboxChannels.id, seller.channelId));
    await db
      .update(inboxChannels)
      .set({ type: 'instagram', providerIdentityRef: IG_OTHER_ACCOUNT, isCoexistence: false })
      .where(eq(inboxChannels.id, other.channelId));

    const routes = [
      channelRoute({
        id: seller.channelId,
        workspaceId: seller.workspaceId,
      }),
      channelRoute({
        id: other.channelId,
        workspaceId: other.workspaceId,
        providerIdentityRef: IG_OTHER_ACCOUNT,
      }),
    ];
    const map = (body: unknown) => {
      const result = verifyAndMapInstagramReceipts({
        ...signedBytes(body),
        secret: IG_SECRET,
        channels: routes,
      });
      if (!result.ok) throw new Error('Synthetic mapper rejected fixture');
      return result.plan.rows;
    };
    const members = new Map([
      [`${seller.workspaceId}:${seller.userId}`, seller.memberId],
      [`${other.workspaceId}:${other.userId}`, other.memberId],
    ]);
    const app = new Hono().route(
      '/',
      createInboxRoutes({
        db,
        outbound: createOutbound(false),
        getSessionUser: async (headers) => {
          const id = headers.get('x-test-user');
          return id ? { id, name: 'Seller', role: 'user' } : null;
        },
        findMembership: async (workspaceId, userId) => {
          const memberId = members.get(`${workspaceId}:${userId}`);
          return memberId ? { memberId, role: WorkspaceRole.AGENT } : null;
        },
      })
    );
    const base = (workspaceId: string) => `/api/workspaces/${workspaceId}/inbox`;
    const get = (userId: string, path: string) =>
      app.request(path, { headers: { 'x-test-user': userId } });

    // Identical provider message and sender ids across two account routes must stay isolated.
    const inboundAt = Date.now() - 60_000;
    const message = {
      ...incoming({ mid: 'ig-provider-message-canary', text: 'Synthetic first account' }),
      timestamp: inboundAt,
    };
    const otherMessage = {
      ...message,
      recipient: { id: IG_OTHER_ACCOUNT },
      message: { ...message.message, text: 'Synthetic second account' },
    };
    const inboundBody = envelope([message, message]);
    const [first] = map(inboundBody);
    const [second] = map(envelope([otherMessage], IG_OTHER_ACCOUNT));
    expect(map(inboundBody)).toHaveLength(1);
    expect(first).toMatchObject({ workspaceId: seller.workspaceId, channelId: seller.channelId });
    expect(second).toMatchObject({ workspaceId: other.workspaceId, channelId: other.channelId });
    expect(first!.idempotencyKey).not.toBe(second!.idempotencyKey);
    const firstClaim = await seedClaim(db, first!);
    const secondClaim = await seedClaim(db, second!);
    if (!firstClaim || !secondClaim) throw new Error('Expected distinct claims');
    expect(await db.select().from(inboxMessages)).toHaveLength(0);

    // A stale attempt cannot perform the transaction; the valid attempt projects each row.
    await expect(projectClaim(db, firstClaim, 0)).rejects.toThrow('invalid_receipt');
    expect(await db.select().from(inboxMessages)).toHaveLength(0);
    await expect(projectClaim(db, firstClaim)).resolves.toEqual([
      expect.objectContaining({ status: 'inserted' }),
    ]);
    await expect(projectClaim(db, secondClaim)).resolves.toEqual([
      expect.objectContaining({ status: 'inserted' }),
    ]);
    expect(await seedClaim(db, map(inboundBody)[0]!)).toBeUndefined();
    await expect(projectClaim(db, firstClaim)).rejects.toThrow('invalid_receipt');
    expect(await db.select().from(receipts)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: firstClaim.id, status: 'done', payloadRedacted: null }),
        expect.objectContaining({ id: secondClaim.id, status: 'done', payloadRedacted: null }),
      ])
    );

    const contacts = await db.select().from(inboxContacts);
    expect(contacts).toHaveLength(2);
    expect(contacts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          workspaceId: seller.workspaceId,
          identityRef: IG_CUSTOMER,
          phoneE164: null,
        }),
        expect.objectContaining({
          workspaceId: other.workspaceId,
          identityRef: IG_CUSTOMER,
          phoneE164: null,
        }),
      ])
    );
    const sellerBase = base(seller.workspaceId);
    const otherBase = base(other.workspaceId);
    const listResponse = await get(seller.userId, `${sellerBase}/conversations`);
    expect(listResponse.status).toBe(200);
    expect(listResponse.headers.get('cache-control')).toContain('private');
    const list = await listResponse.json();
    expect(list.counts).toMatchObject({ all: 1, unread: 1, needsAction: 1 });
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({
      channelId: seller.channelId,
      channelType: 'instagram',
      unreadCount: 1,
      lastMessagePreview: 'Synthetic first account',
      lastMessageDirection: 'incoming',
    });
    const thread = `${sellerBase}/conversations/${list.items[0].id}`;
    const detailResponse = await get(seller.userId, thread);
    expect(detailResponse.status).toBe(200);
    const beforeEcho = await detailResponse.json();
    expect(beforeEcho.window).toMatchObject({ state: 'open' });

    // A native echo reflects the seller's own reply but must not extend the reply window.
    const echoBody = envelope([
      { ...echo('ig-echo-canary', 'Synthetic reply'), timestamp: inboundAt + 1_000 },
    ]);
    const echoClaim = await seedClaim(db, map(echoBody)[0]!);
    if (!echoClaim) throw new Error('Expected new echo claim');
    await expect(projectClaim(db, echoClaim)).resolves.toEqual([
      expect.objectContaining({ status: 'inserted' }),
    ]);
    expect(await seedClaim(db, map(echoBody)[0]!)).toBeUndefined();
    const afterEchoResponse = await get(seller.userId, thread);
    expect(afterEchoResponse.status).toBe(200);
    const afterEcho = await afterEchoResponse.json();
    expect(afterEcho.window).toEqual(beforeEcho.window);
    expect(afterEcho).toMatchObject({
      lastMessagePreview: 'Synthetic reply',
      lastMessageDirection: 'outgoing',
      unreadCount: 1,
    });
    const refreshed = await (await get(seller.userId, `${sellerBase}/conversations`)).json();
    expect(refreshed.counts).toMatchObject({ all: 1, unread: 1, needsAction: 0 });
    const timelineResponse = await get(seller.userId, `${thread}/timeline`);
    expect(timelineResponse.status).toBe(200);
    const timeline = await timelineResponse.json();
    expect(timeline.items).toEqual([
      expect.objectContaining({
        kind: 'message',
        message: expect.objectContaining({
          content: 'Synthetic reply',
          origin: 'native_echo',
          direction: 'outgoing',
          retryEligible: false,
        }),
      }),
      expect.objectContaining({
        kind: 'message',
        message: expect.objectContaining({
          content: 'Synthetic first account',
          origin: 'customer',
          direction: 'incoming',
          retryEligible: false,
        }),
      }),
    ]);

    const otherListResponse = await get(other.userId, `${otherBase}/conversations`);
    expect(otherListResponse.status).toBe(200);
    const otherList = await otherListResponse.json();
    expect(otherList.items).toHaveLength(1);
    expect(otherList.items[0]).toMatchObject({
      channelId: other.channelId,
      lastMessagePreview: 'Synthetic second account',
    });
    expect((await get(other.userId, thread)).status).toBe(404);
    expect((await get(other.userId, `${thread}/timeline`)).status).toBe(404);
    expect((await get(other.userId, `${otherBase}/conversations/${list.items[0].id}`)).status).toBe(
      404
    );
    const wire = JSON.stringify([list, beforeEcho, afterEcho, refreshed, timeline]);
    for (const secret of [
      IG_CUSTOMER,
      IG_ACCOUNT,
      IG_OTHER_ACCOUNT,
      'ig-provider-message-canary',
      'ig-echo-canary',
    ])
      expect(wire).not.toContain(secret);
    expect(wire).not.toMatch(
      /providerMessageId|identityRef|lastIncomingSeq|lastReadSeq|searchText/
    );
    expect(wire).not.toContain('Synthetic second account');
    expect(await db.select().from(inboxMessages)).toHaveLength(3);
    expect(await db.select().from(inboxOutbox)).toHaveLength(0);
  });
});
