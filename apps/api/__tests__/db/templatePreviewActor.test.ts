import { randomUUID } from 'node:crypto';
import {
  permissionsForRole,
  templatePreviewResponseSchema,
  WorkspaceRole,
  WorkspaceStatus,
} from '@repo/contracts';
import {
  inboxContacts,
  inboxConversations,
  sessions,
  whatsappTemplates,
  workspaceMembers,
  workspaces,
} from '@repo/database';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { createActorBoundTemplatePreviewRoutes } from '../../src/modules/inbox/templateChooser/actorBoundRoutes';
import { createTemplateChooserRoutes } from '../../src/modules/inbox/templateChooser/routes';
import { inboxTenant } from '../utils/inboxFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

describe('staged exact actor-bound template preview over disposable PostgreSQL', () => {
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
  async function seed() {
    const { db } = test;
    const a = await inboxTenant(db);
    const b = await inboxTenant(db);
    const [contact] = await db
      .insert(inboxContacts)
      .values({ workspaceId: a.workspaceId, channelId: a.channelId, identityRef: '919000000001' })
      .returning();
    const [conversation] = await db
      .insert(inboxConversations)
      .values({
        workspaceId: a.workspaceId,
        channelId: a.channelId,
        contactId: contact!.id,
        sortAt: new Date(),
      })
      .returning();
    const [session] = await db
      .insert(sessions)
      .values({ userId: a.userId, token: randomUUID(), expiresAt: new Date(Date.now() + 60000) })
      .returning();
    await db.insert(whatsappTemplates).values([
      {
        workspaceId: a.workspaceId,
        channelId: a.channelId,
        name: 'test_only_approved',
        language: 'en',
        status: 'APPROVED',
        components: [{ type: 'BODY', text: 'Literal 100% {{1}}' }],
        lastSyncedAt: new Date(),
      },
      {
        workspaceId: a.workspaceId,
        channelId: a.channelId,
        name: 'test_only_paused',
        language: 'en',
        status: 'PAUSED',
        components: [{ type: 'BODY', text: 'Not approved' }],
        lastSyncedAt: new Date(),
      },
      {
        workspaceId: b.workspaceId,
        channelId: b.channelId,
        name: 'foreign_secret_fixture',
        language: 'en',
        status: 'APPROVED',
        components: [{ type: 'BODY', text: 'Foreign' }],
        lastSyncedAt: new Date(),
      },
    ]);
    const user = { id: a.userId, name: 'Fixture', role: 'user', emailVerified: true };
    const dependencies = {
      getSessionUser: async () => user,
      findMembership: async () => ({ memberId: a.memberId, role: WorkspaceRole.AGENT }),
    };
    let beforeVerify: (() => Promise<void>) | undefined;
    const getSession = async () => {
      await beforeVerify?.();
      return { user, session: { id: session!.id, userId: a.userId, token: session!.token } };
    };
    const staged = createActorBoundTemplatePreviewRoutes({ db, ...dependencies, getSession });
    const old = createTemplateChooserRoutes({ db, ...dependencies });
    const app = new Hono().route('/', old).route('/', staged);
    const input = {
      expectedUserId: a.userId,
      expectedMemberId: a.memberId,
      expectedSessionId: session!.id,
      expectedConversationId: conversation!.id,
      expectedPermissions: permissionsForRole(WorkspaceRole.AGENT),
    };
    const url = `/api/workspaces/${a.workspaceId}/inbox/channels/${a.channelId}/templates`;
    function read(patch: Record<string, unknown> = {}, suffix = '', method = 'POST', path = url) {
      return app.request(`${path}/preview${suffix}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        ...(method === 'GET' ? {} : { body: JSON.stringify({ ...input, ...patch }) }),
      });
    }
    return {
      db,
      a,
      b,
      conversation: conversation!,
      session: session!,
      app,
      url,
      input,
      read,
      old,
      beforeVerify: (fn: () => Promise<void>) => {
        beforeVerify = fn;
      },
    };
  }
  async function refused(response: Response, status: number) {
    expect(response.status).toBe(status);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.text()).not.toMatch(
      /test_only_approved|foreign_secret_fixture|Literal 100/
    );
  }
  it('returns actual approved preview and exact actor, literal body search, no mutation', async () => {
    const f = await seed();
    const initial = await f.db.select().from(whatsappTemplates);
    const response = await f.read({ q: '100%' });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const body = templatePreviewResponseSchema.parse(await response.json());
    expect(body).toMatchObject({
      workspaceId: f.a.workspaceId,
      userId: f.a.userId,
      memberId: f.a.memberId,
      sessionId: f.session.id,
      conversationId: f.conversation.id,
      permissions: f.input.expectedPermissions,
    });
    expect(body.items.map(({ name }) => name)).toEqual(['test_only_approved']);
    expect(JSON.stringify(body)).not.toContain(f.session.token);
    expect(await f.db.select().from(whatsappTemplates)).toEqual(initial);
  });
  it('refuses forged member/user/session/permissions and foreign conversation/channel', async () => {
    const f = await seed();
    await refused(await f.read({ expectedUserId: f.b.userId }), 401);
    await refused(await f.read({ expectedSessionId: randomUUID() }), 401);
    await refused(await f.read({ expectedMemberId: f.b.memberId }), 404);
    await refused(await f.read({ expectedPermissions: ['inbox.read'] }), 403);
    await refused(await f.read({ expectedConversationId: randomUUID() }), 404);
    await refused(await f.read({}, '', 'POST', f.url.replace(f.a.channelId, f.b.channelId)), 404);
  });
  it.each(['removed', 'demoted', 'workspace', 'expired', 'revoked', 'rotated'] as const)(
    'refuses %s authority after middleware and auth verification',
    async (kind) => {
      const f = await seed();
      f.beforeVerify(async () => {
        if (kind === 'removed')
          await f.db
            .update(workspaceMembers)
            .set({ removedAt: new Date() })
            .where(eq(workspaceMembers.id, f.a.memberId));
        if (kind === 'demoted')
          await f.db
            .update(workspaceMembers)
            .set({ role: WorkspaceRole.OWNER })
            .where(eq(workspaceMembers.id, f.a.memberId));
        if (kind === 'workspace')
          await f.db
            .update(workspaces)
            .set({ status: WorkspaceStatus.DELETING })
            .where(eq(workspaces.id, f.a.workspaceId));
        if (kind === 'expired')
          await f.db
            .update(sessions)
            .set({ expiresAt: new Date(0) })
            .where(eq(sessions.id, f.session.id));
        if (kind === 'revoked') await f.db.delete(sessions).where(eq(sessions.id, f.session.id));
        if (kind === 'rotated')
          await f.db
            .update(sessions)
            .set({ token: randomUUID() })
            .where(eq(sessions.id, f.session.id));
      });
      await refused(
        await f.read(),
        kind === 'removed' || kind === 'workspace' ? 404 : kind === 'demoted' ? 403 : 401
      );
    }
  );
  it('legacy GET stays available, staged endpoint absent from legacy mount and no writes or URL search', async () => {
    const f = await seed();
    expect((await f.app.request(f.url)).status).toBe(200);
    expect((await f.old.request(`${f.url}/preview`, { method: 'POST' })).status).toBe(404);
    await refused(await f.read({}, '?q=leak'), 422);
    expect((await f.read({}, '', 'PATCH')).status).toBe(404);
    expect((await f.read({}, '', 'DELETE')).status).toBe(404);
    await f.db
      .update(whatsappTemplates)
      .set({ status: 'PAUSED' })
      .where(eq(whatsappTemplates.name, 'test_only_approved'));
    const page = templatePreviewResponseSchema.parse(await (await f.read()).json());
    expect(page.items).toEqual([]);
  });
});
