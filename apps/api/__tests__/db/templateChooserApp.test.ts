import { WorkspaceRole } from '@repo/contracts';
import { whatsappTemplates } from '@repo/database';
import { Hono } from 'hono';

import { createApp } from '../../src/app';
import { createInboxRoutes } from '../../src/modules/inbox/routes';
import { createOutbound } from '../../src/modules/inbox/outbound';
import { createTemplateChooserRoutes } from '../../src/modules/inbox/templateChooser/routes';
import { inboxTenant } from '../utils/inboxFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

describe('Template chooser mounted in the composed app', () => {
  let test: TestDatabase;
  beforeAll(async () => {
    test = await createTestDatabase();
  });
  afterAll(async () => {
    await test?.dispose();
  });

  // Compose the real app with the real inbox router and the template router, as the server does.
  async function fixture() {
    const { db } = test;
    const a = await inboxTenant(db);
    const b = await inboxTenant(db);
    const members = new Map([
      [a.userId + a.workspaceId, a.memberId],
      [b.userId + b.workspaceId, b.memberId],
    ]);
    const dependencies = {
      getSessionUser: async (headers: Headers) => {
        const id = headers.get('x-user');
        return id ? { id, name: 'Seller', role: 'user' } : null;
      },
      findMembership: async (workspaceId: string, userId: string) => {
        const memberId = members.get(userId + workspaceId);
        return memberId ? { memberId, role: WorkspaceRole.AGENT } : null;
      },
    };
    const app = createApp({
      corsOrigins: [],
      authHandler: new Hono() as never,
      inboxRoutes: createInboxRoutes({ db, outbound: createOutbound(false), ...dependencies }),
      templateChooserRoutes: createTemplateChooserRoutes({ db, ...dependencies }),
      productRoutes: new Hono() as never,
      workspaceRoutes: new Hono() as never,
    });
    await db.insert(whatsappTemplates).values([
      {
        workspaceId: a.workspaceId,
        channelId: a.channelId,
        name: 'test_only_a',
        language: 'en',
        status: 'APPROVED',
        components: [{ type: 'BODY', text: 'Hello' }],
        lastSyncedAt: new Date(),
      },
      {
        workspaceId: b.workspaceId,
        channelId: b.channelId,
        name: 'test_only_b',
        language: 'en',
        status: 'APPROVED',
        components: [{ type: 'BODY', text: 'Hello' }],
        lastSyncedAt: new Date(),
      },
    ]);
    const get = (workspaceId: string, channelId: string, user?: string) =>
      app.request(`/api/workspaces/${workspaceId}/inbox/channels/${channelId}/templates`, {
        headers: user ? { 'x-user': user } : {},
      });
    return { app, a, b, get };
  }

  it('serves the list through the composed app and keeps the inbox routes working', async () => {
    const { app, a, get } = await fixture();
    const response = await get(a.workspaceId, a.channelId, a.userId);
    expect(response.status).toBe(200);
    expect(response.headers.get('x-request-id')).toBeTruthy();
    expect((await response.json()).items.map((item: { name: string }) => item.name)).toEqual([
      'test_only_a',
    ]);
    const counts = await app.request(`/api/workspaces/${a.workspaceId}/inbox/counts`, {
      headers: { 'x-user': a.userId },
    });
    expect(counts.status).toBe(200);
  });

  it('answers 401 without a session and 404 for another workspace or its channel', async () => {
    const { a, b, get } = await fixture();
    expect((await get(a.workspaceId, a.channelId)).status).toBe(401);
    const foreignWorkspace = await get(b.workspaceId, b.channelId, a.userId);
    expect(foreignWorkspace.status).toBe(404);
    expect((await foreignWorkspace.json()).error.code).toBe('workspace_not_found');
    const foreignChannel = await get(a.workspaceId, b.channelId, a.userId);
    expect(foreignChannel.status).toBe(404);
    const body = await foreignChannel.json();
    expect(body.error.code).toBe('channel_not_found');
    expect(JSON.stringify(body)).not.toContain('test_only_b');
  });

  it('marks every outcome of the template read private and uncacheable', async () => {
    const { app, a, b, get } = await fixture();
    const NO_STORE = 'private, no-store';
    const cases: [string, Response][] = [
      ['ok', await get(a.workspaceId, a.channelId, a.userId)],
      ['no session', await get(a.workspaceId, a.channelId)],
      ['foreign workspace', await get(b.workspaceId, b.channelId, a.userId)],
      ['foreign channel', await get(a.workspaceId, b.channelId, a.userId)],
      ['not a channel id', await get(a.workspaceId, 'not-a-uuid', a.userId)],
      [
        'bad query',
        await app.request(
          `/api/workspaces/${a.workspaceId}/inbox/channels/${a.channelId}/templates?limit=0`,
          { headers: { 'x-user': a.userId } }
        ),
      ],
    ];
    expect(cases.map(([, response]) => response.status)).toEqual([200, 401, 404, 404, 404, 422]);
    for (const [label, response] of cases) {
      expect([label, response.headers.get('cache-control')]).toEqual([label, NO_STORE]);
    }
  });

  it('keeps the policy on an unexpected failure', async () => {
    const { a } = await fixture();
    const failing = {
      transaction: () => {
        throw new Error('boom');
      },
    } as never;
    const app = createApp({
      corsOrigins: [],
      authHandler: new Hono() as never,
      inboxRoutes: new Hono() as never,
      productRoutes: new Hono() as never,
      workspaceRoutes: new Hono() as never,
      templateChooserRoutes: createTemplateChooserRoutes({
        db: failing,
        getSessionUser: async () => ({ id: a.userId, name: 'Seller', role: 'user' }),
        findMembership: async () => ({ memberId: a.memberId, role: WorkspaceRole.AGENT }),
      }),
    });
    const response = await app.request(
      `/api/workspaces/${a.workspaceId}/inbox/channels/${a.channelId}/templates`
    );
    expect(response.status).toBe(500);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
  });
});
