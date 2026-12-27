import { randomUUID } from 'node:crypto';
import { WorkspaceRole } from '@repo/contracts';
import { Hono } from 'hono';
import { createInboxRoutes } from '../../../src/modules/inbox/routes';
import { createFakeDatabase } from '../../utils/fakeDatabase';

const workspaceId = randomUUID();
const base = '/api/workspaces/' + workspaceId + '/inbox';
const thread = base + '/conversations/' + randomUUID();
const { db, calls } = createFakeDatabase([]);
const app = new Hono().route(
  '/',
  createInboxRoutes({
    db,
    getSessionUser: async (headers) =>
      headers.has('anonymous') ? null : { id: 'user', name: 'Seller', role: 'user' },
    findMembership: async (id) =>
      id === workspaceId ? { memberId: randomUUID(), role: WorkspaceRole.AGENT } : null,
  })
);

describe('Inbox HTTP validation', () => {
  it('requires a session and hides inaccessible workspaces before parsing filters', async () => {
    expect((await app.request(base + '/counts', { headers: { anonymous: '1' } })).status).toBe(401);
    expect(
      (await app.request(base.replace(workspaceId, randomUUID()) + '/conversations?offset=1'))
        .status
    ).toBe(404);
    expect((await app.request(base + '/conversations/invalid')).status).toBe(404);
  });
  it.each([
    'tab=needsAction',
    'tab=open',
    'offset=1',
    'from=yesterday',
    'limit=0',
    'limit=101',
    'cursor=e30',
    'cursor=bad',
    'limit=1&limit=2',
  ])('rejects %s', async (query) => {
    expect((await app.request(base + '/conversations?' + query)).status).toBe(422);
  });
  it('rejects malformed sequence keys, JSON and unrecognized commands', async () => {
    expect((await app.request(thread + '/timeline?cursor=e30')).status).toBe(422);
    const post = { method: 'POST', headers: { 'content-type': 'application/json' } };
    expect((await app.request(thread + '/read', { ...post, body: '{' })).status).toBe(400);
    expect(
      (await app.request(thread + '/read', { ...post, body: '{"source":"other"}' })).status
    ).toBe(422);
    expect(
      (await app.request(thread + '/status', { ...post, body: '{"status":"pending"}' })).status
    ).toBe(422);
    expect(calls).toHaveLength(0);
  });
});
