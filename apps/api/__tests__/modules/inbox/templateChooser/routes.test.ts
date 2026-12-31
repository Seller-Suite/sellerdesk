import { WorkspaceRole } from '@repo/contracts';
import type { Database } from '@repo/database';
import { Hono } from 'hono';

import { createTemplateChooserRoutes } from '../../../../src/modules/inbox/templateChooser/routes';

// A caller whose role grants no permission at all, to prove the guard runs before any query.
jest.mock('@repo/contracts', () => ({
  ...jest.requireActual('@repo/contracts'),
  permissionsForRole: () => [],
}));

const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';
const CHANNEL_ID = '22222222-2222-4222-8222-222222222222';

describe('Template chooser route guards', () => {
  // Build the router over a database that fails the test if anything reaches it.
  function build(user: boolean) {
    const db = {
      transaction: jest.fn(() => {
        throw new Error('the database must not be reached');
      }),
    } as unknown as Database;
    const app = new Hono().route(
      '/',
      createTemplateChooserRoutes({
        db,
        getSessionUser: async () => (user ? { id: 'user', name: 'Seller', role: 'user' } : null),
        findMembership: async () => ({ memberId: 'member', role: WorkspaceRole.AGENT }),
      })
    );
    return { app, db };
  }
  const path = (query = '') =>
    `/api/workspaces/${WORKSPACE_ID}/inbox/channels/${CHANNEL_ID}/templates${query}`;

  it('answers 401 before anything else when there is no session', async () => {
    const { app, db } = build(false);
    const response = await app.request(path());
    expect(response.status).toBe(401);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it('answers 403 without reading templates when inbox.read is missing, even for a bad query', async () => {
    const { app, db } = build(true);
    for (const query of ['', '?limit=999']) {
      const response = await app.request(path(query));
      expect(response.status).toBe(403);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      expect((await response.json()).error.code).toBe('forbidden');
    }
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it('adds the cache policy to the template read only, not to other paths of the router', async () => {
    const { app } = build(true);
    const other = await app.request(
      `/api/workspaces/${WORKSPACE_ID}/inbox/channels/${CHANNEL_ID}/other`
    );
    expect(other.status).toBe(404);
    expect(other.headers.get('cache-control')).toBeNull();
  });
});
