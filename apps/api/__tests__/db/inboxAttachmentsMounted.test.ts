import { randomUUID } from 'node:crypto';
import { WorkspaceRole } from '@repo/contracts';
import {
  inboxContacts,
  inboxConversations,
  inboxMessageAttachments,
  inboxMessages,
} from '@repo/database';
import { Hono } from 'hono';
import { sql } from 'drizzle-orm';
import { createOutbound } from '../../src/modules/inbox/outbound';
import { createInboxRoutes } from '../../src/modules/inbox/routes';
import { createTemplateChooserRoutes } from '../../src/modules/inbox/templateChooser/routes';
import { createInboxAttachmentRoutes } from '../../src/modules/inboxAttachments/routes';
import { createFakeAttachmentStorage } from '../utils/fakeAttachmentStorage';
import { inboxTenant } from '../utils/inboxFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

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

// Composes the real inbox, template chooser and attachment routes in the order the staged host patch mounts them in createApp.
async function mounted(authenticated = true) {
  const t = await inboxTenant(test.db);
  const getSessionUser = async () =>
    authenticated ? { id: t.userId, name: 'Seller', role: 'user' } : null;
  const findMembership = async (id: string) =>
    id === t.workspaceId ? { memberId: t.memberId, role: WorkspaceRole.AGENT } : null;
  const fake = createFakeAttachmentStorage();
  const app = new Hono()
    .route(
      '/',
      createInboxRoutes({
        db: test.db,
        outbound: createOutbound(true),
        getSessionUser,
        findMembership,
      })
    )
    .route('/', createTemplateChooserRoutes({ db: test.db, getSessionUser, findMembership }))
    .route(
      '/',
      createInboxAttachmentRoutes({
        db: test.db,
        getSessionUser,
        findMembership,
        storage: fake.storage,
        policy: { downloadUrlTtlSeconds: 90, downloadUrlOrigin: 'https://objects.example.test' },
      })
    );
  return { t, app, fake, base: `/api/workspaces/${t.workspaceId}/inbox` };
}

// A copied attachment on an incoming message of the tenant's channel.
async function copiedAttachment(t: Awaited<ReturnType<typeof inboxTenant>>) {
  const [contact] = await test.db
    .insert(inboxContacts)
    .values({ workspaceId: t.workspaceId, channelId: t.channelId, identityRef: randomUUID() })
    .returning();
  const [conversation] = await test.db
    .insert(inboxConversations)
    .values({
      workspaceId: t.workspaceId,
      channelId: t.channelId,
      contactId: contact!.id,
      sortAt: new Date(),
    })
    .returning();
  const [message] = await test.db
    .insert(inboxMessages)
    .values({
      workspaceId: t.workspaceId,
      channelId: t.channelId,
      conversationId: conversation!.id,
      seq: sql`nextval('inbox_item_seq')`,
      providerMessageId: `wamid-${randomUUID()}`,
      direction: 'incoming',
      origin: 'customer',
      kind: 'media',
      providerCreatedAt: new Date(),
    })
    .returning();
  const id = randomUUID();
  await test.db.insert(inboxMessageAttachments).values({
    id,
    workspaceId: t.workspaceId,
    messageId: message!.id,
    kind: 'file',
    contentType: 'application/pdf',
    fileName: 'invoice.pdf',
    byteSize: 100n,
    storagePath: `${t.workspaceId}/${conversation!.id}/${message!.id}/${id}.pdf`,
    copyStatus: 'copied',
  });
  return id;
}

describe('the attachment routes mounted after the inbox routes', () => {
  it('are reached, are not shadowed by the inbox routes, and leave every sibling route working', async () => {
    const { t, app, fake, base } = await mounted();
    const attachmentId = await copiedAttachment(t);

    const download = await app.request(`${base}/attachments/${attachmentId}/url`);
    expect(download.status).toBe(200);
    expect(download.headers.get('cache-control')).toBe('private, no-store');
    expect((await download.json()).attachmentId).toBe(attachmentId);
    expect(fake.signCalls).toHaveLength(1);

    expect((await app.request(`${base}/attachments/uploads/${randomUUID()}`)).status).toBe(404);
    expect((await app.request(`${base}/counts`)).status).toBe(200);
    expect((await app.request(`${base}/conversations`)).status).toBe(200);
    expect((await app.request(`${base}/channels`)).status).toBe(200);
  });

  it('still refuse an unauthenticated caller, and a caller of another workspace, once mounted', async () => {
    const anonymous = await mounted(false);
    const attachmentId = await copiedAttachment(anonymous.t);
    expect(
      (await anonymous.app.request(`${anonymous.base}/attachments/${attachmentId}/url`)).status
    ).toBe(401);
    expect(anonymous.fake.signCalls).toHaveLength(0);

    const other = await mounted();
    const foreign = `/api/workspaces/${randomUUID()}/inbox/attachments/${attachmentId}/url`;
    expect((await other.app.request(foreign)).status).toBe(404);
    expect(other.fake.signCalls).toHaveLength(0);
  });
});
