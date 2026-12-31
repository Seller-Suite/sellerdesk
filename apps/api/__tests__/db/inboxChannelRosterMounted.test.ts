import { WorkspaceRole } from '@repo/contracts';
import { Hono } from 'hono';
import { createOutbound } from '../../src/modules/inbox/outbound';
import { createInboxRoutes } from '../../src/modules/inbox/routes';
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

// Mounts the real inbox routes, the way the API does, so the roster is reached through them.
async function mounted(authenticated = true) {
  const t = await inboxTenant(test.db);
  const app = new Hono().route(
    '/',
    createInboxRoutes({
      db: test.db,
      outbound: createOutbound(true),
      getSessionUser: async () =>
        authenticated ? { id: t.userId, name: 'Seller', role: 'user' } : null,
      findMembership: async (id) =>
        id === t.workspaceId ? { memberId: t.memberId, role: WorkspaceRole.AGENT } : null,
    })
  );
  return { t, app, base: `/api/workspaces/${t.workspaceId}/inbox` };
}

describe('the channel roster mounted on the inbox routes', () => {
  it('answers the roster for the session workspace without touching the sibling routes', async () => {
    const { t, app, base } = await mounted();
    const roster = await app.request(`${base}/channels`);
    expect(roster.status).toBe(200);
    expect(roster.headers.get('cache-control')).toBe('private, no-store');
    expect((await roster.json()).items.map((item: { id: string }) => item.id)).toEqual([
      t.channelId,
    ]);
    expect((await app.request(`${base}/counts`)).status).toBe(200);
    expect((await app.request(`${base}/conversations`)).status).toBe(200);
    // The private search still refuses a query string before authentication.
    const search = await app.request(`${base}/search?q=x`, { method: 'POST' });
    expect(search.status).toBe(422);
    expect(search.headers.get('cache-control')).toBe('private, no-store');
  });

  it('is refused without a session, and only GET is offered', async () => {
    const { app, base } = await mounted(false);
    const roster = await app.request(`${base}/channels`);
    expect(roster.status).toBe(401);
    expect(roster.headers.get('cache-control')).toBe('private, no-store');
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const response = await app.request(`${base}/channels`, { method });
      expect([401, 404, 405]).toContain(response.status);
    }
  });
});
