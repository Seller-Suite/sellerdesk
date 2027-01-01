import { randomUUID } from 'node:crypto';
import { WorkspaceRole } from '@repo/contracts';
import { Hono } from 'hono';
import { receive } from '../../src/modules/inbox/messages';
import { createOutbound } from '../../src/modules/inbox/outbound';
import { createInboxRoutes } from '../../src/modules/inbox/routes';
import { EXPECTED_MEMBER_HEADER } from '../../src/modules/inbox/constants';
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

// One tenant with an unread customer thread, and the inbox routes mounted the way the API mounts them.
async function mounted() {
  const t = await inboxTenant(test.db);
  const other = await inboxTenant(test.db);
  const inbound = await receive(t.workspaceId, test.db, {
    channelId: t.channelId,
    providerMessageId: randomUUID(),
    kind: 'text',
    origin: 'customer',
    content: 'Hello',
    identityRef: '919999999999',
    providerCreatedAt: new Date(Date.now() - 1000),
  });
  if (inbound.status !== 'inserted') throw new Error('Fixture failed');
  const app = new Hono().route(
    '/',
    createInboxRoutes({
      db: test.db,
      outbound: createOutbound(true),
      getSessionUser: async () => ({ id: t.userId, name: 'Seller', role: 'user' }),
      findMembership: async (id) =>
        id === t.workspaceId ? { memberId: t.memberId, role: WorkspaceRole.AGENT } : null,
    })
  );
  const base = `/api/workspaces/${t.workspaceId}/inbox`;
  const thread = `${base}/conversations/${inbound.conversationId}`;
  // Each supported read, sent with an optional expected-member header.
  const reads = {
    counts: (member?: string) => app.request(`${base}/counts`, { headers: header(member) }),
    list: (member?: string) => app.request(`${base}/conversations`, { headers: header(member) }),
    detail: (member?: string) => app.request(thread, { headers: header(member) }),
    timeline: (member?: string) => app.request(`${thread}/timeline`, { headers: header(member) }),
    search: (member?: string) =>
      app.request(`${base}/search`, {
        method: 'POST',
        headers: { ...header(member), 'content-type': 'application/json' },
        body: JSON.stringify({ q: 'hello' }),
      }),
  };
  return { t, other, reads, app, thread };
}

function header(member?: string): Record<string, string> {
  return member === undefined ? {} : { [EXPECTED_MEMBER_HEADER]: member };
}

const NAMES = ['counts', 'list', 'detail', 'timeline', 'search'] as const;

describe.each(NAMES)('the %s read names the selected member', (name) => {
  it('serves a client that sends no member, and one that names the resolved member in any case', async () => {
    const { t, reads } = await mounted();
    for (const member of [undefined, t.memberId, t.memberId.toUpperCase()]) {
      const response = await reads[name](member);
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
    }
  });

  it('refuses another member, a member of another tenant and a malformed id as not found, reading nothing', async () => {
    const { other, reads } = await mounted();
    const spy = jest.spyOn(test.db, 'transaction');
    try {
      for (const member of [randomUUID(), other.memberId, 'not-a-uuid', '']) {
        const response = await reads[name](member);
        expect(response.status).toBe(404);
        expect((await response.json()).error.code).toBe('workspace_not_found');
        expect(response.headers.get('cache-control')).toBe('private, no-store');
      }
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});

it('refuses a wrong member before it validates the request', async () => {
  const { t, other } = await mounted();
  const app = new Hono().route(
    '/',
    createInboxRoutes({
      db: test.db,
      outbound: createOutbound(true),
      getSessionUser: async () => ({ id: t.userId, name: 'Seller', role: 'user' }),
      findMembership: async () => ({ memberId: t.memberId, role: WorkspaceRole.AGENT }),
    })
  );
  const response = await app.request(
    `/api/workspaces/${t.workspaceId}/inbox/conversations?limit=0&bogus=1`,
    { headers: header(other.memberId) }
  );
  expect(response.status).toBe(404);
  expect((await response.json()).error.code).toBe('workspace_not_found');
});

it('refuses every command naming a different actor before any transactional read or write', async () => {
  const { app, thread, other } = await mounted();
  const cases = [
    ['/read', 'POST', { source: 'open' }],
    ['/read', 'POST', { source: 'arrival' }],
    ['/status', 'POST', { status: 'resolved' }],
    ['/status', 'POST', { status: 'open' }],
    ['/unread', 'POST', undefined],
    ['/needs-action', 'PUT', { value: true }],
    ['/needs-action', 'PUT', { value: false }],
  ] as const;
  const spy = jest.spyOn(test.db, 'transaction');
  try {
    for (const [path, method, body] of cases) {
      const response = await app.request(thread + path, {
        method,
        headers: { ...header(other.memberId), 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      expect(response.status).toBe(404);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
    }
    expect(spy).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
});
