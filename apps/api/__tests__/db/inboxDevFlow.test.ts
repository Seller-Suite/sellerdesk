import { eq } from 'drizzle-orm';
import {
  inboxChannels,
  inboxMessages,
  inboxWebhookEvents as receipts,
  users,
  workspaceMembers,
} from '@repo/database';
import { Hono } from 'hono';
import { WorkspaceRole } from '@repo/contracts';
import {
  buildSyntheticWhatsappBody,
  deliverSyntheticMessage,
  drainReceipts,
  seedLocalChannel,
} from '../../src/modules/inbox/dev/devInboxFlow';
import { createOutbound } from '../../src/modules/inbox/outbound';
import { list } from '../../src/modules/inbox/queries';
import { createInboxRoutes } from '../../src/modules/inbox/routes';
import { metaNative } from '../../src/modules/integrations/metaNative/metaWebhookVerifier';
import { metaWebhook } from '../../src/webhooks/metaWebhook';
import { inboxTenant, actingAs } from '../utils/inboxFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

const SECRET = 'local-dummy-secret';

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

// Gives a local user, finds their email and returns an in-process API that accepts the helper's signed requests.
async function fixture() {
  const { db } = test;
  const tenant = await inboxTenant(db);
  const [user] = await db.select().from(users).where(eq(users.id, tenant.userId));
  const app = new Hono()
    .route(
      '/webhooks/meta',
      metaWebhook({
        db,
        provider: metaNative({ META_APP_SECRET: SECRET, META_WEBHOOK_VERIFY_TOKEN: 'x' }),
      })
    )
    .route(
      '/',
      createInboxRoutes({
        db,
        outbound: createOutbound(false),
        getSessionUser: async () => ({ id: tenant.userId, name: 'Seller', role: 'user' }),
        findMembership: async (workspaceId) =>
          workspaceId === tenant.workspaceId
            ? { memberId: tenant.memberId, role: WorkspaceRole.AGENT }
            : null,
      })
    );
  return { db, tenant, email: user!.email, app };
}

it('seeds idempotently, delivers a signed message through the real receiver and processes only its own receipt', async () => {
  const { db, tenant, email, app } = await fixture();

  const first = await seedLocalChannel(db, { email });
  const again = await seedLocalChannel(db, { email: email.toUpperCase() });
  expect(first).toMatchObject({ workspaceId: tenant.workspaceId, created: true });
  expect(again).toMatchObject({ channelId: first.channelId, created: false });

  // Unrelated receipts already waiting: another workspace's channel, and another message on this very channel.
  const other = await inboxTenant(db);
  const [otherChannel] = await db
    .select()
    .from(inboxChannels)
    .where(eq(inboxChannels.id, other.channelId));
  for (const [route, messageId] of [
    [otherChannel!.providerIdentityRef, 'wamid.unrelated-other-tenant'],
    [first.phoneNumberId, 'wamid.unrelated-same-channel'],
  ] as const) {
    const unrelated = buildSyntheticWhatsappBody({
      phoneNumberId: route,
      from: '15555550999',
      text: 'Unrelated',
      messageId,
    });
    expect(
      await deliverSyntheticMessage({ receiver: app, appSecret: SECRET, body: unrelated })
    ).toBe(200);
  }

  const messageId = 'wamid.local-1';
  const body = buildSyntheticWhatsappBody({
    phoneNumberId: first.phoneNumberId,
    from: '15555550100',
    text: 'Local hello',
    messageId,
  });
  expect(await deliverSyntheticMessage({ receiver: app, appSecret: SECRET, body })).toBe(200);
  // A retried delivery of the same message adds nothing, and a wrong signature is refused.
  expect(await deliverSyntheticMessage({ receiver: app, appSecret: SECRET, body })).toBe(200);
  expect(await deliverSyntheticMessage({ receiver: app, appSecret: 'wrong', body })).toBe(401);
  expect(await db.select().from(receipts)).toHaveLength(3);

  expect(await drainReceipts(db, { channelId: first.channelId, providerEventRef: messageId })).toBe(
    1
  );
  expect(await drainReceipts(db, { channelId: first.channelId, providerEventRef: messageId })).toBe(
    0
  );

  const states = await db
    .select({ ref: receipts.providerEventRef, status: receipts.status })
    .from(receipts);
  expect(Object.fromEntries(states.map((row) => [row.ref, row.status]))).toEqual({
    'wamid.local-1': 'done',
    'wamid.unrelated-other-tenant': 'pending',
    'wamid.unrelated-same-channel': 'pending',
  });
  expect(await db.select().from(inboxMessages)).toHaveLength(1);

  const page = await (
    await app.request(`/api/workspaces/${tenant.workspaceId}/inbox/conversations?tab=unread`)
  ).json();
  expect(page.counts).toMatchObject({ all: 1, unread: 1 });
  expect(page.items[0]).toMatchObject({
    channelId: first.channelId,
    lastMessagePreview: 'Local hello',
  });
  expect((await list(tenant.workspaceId, db, actingAs(tenant.memberId))).items).toHaveLength(1);
  expect((await list(other.workspaceId, db, actingAs(other.memberId))).items).toHaveLength(0);
});

it('refuses an unknown email, a removed member and a workspace the user does not belong to', async () => {
  const { db, tenant, email } = await fixture();
  await expect(seedLocalChannel(db, { email: 'nobody@example.test' })).rejects.toThrow(
    'No active workspace'
  );
  await expect(
    seedLocalChannel(db, { email, workspaceId: '00000000-0000-4000-8000-000000000001' })
  ).rejects.toThrow('No active workspace');
  await db
    .update(workspaceMembers)
    .set({ removedAt: new Date() })
    .where(eq(workspaceMembers.id, tenant.memberId));
  await expect(seedLocalChannel(db, { email })).rejects.toThrow('No active workspace');
});
