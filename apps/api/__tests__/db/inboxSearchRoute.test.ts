import { randomUUID } from 'node:crypto';
import { WorkspaceRole, WorkspaceStatus } from '@repo/contracts';
import { users, workspaceMembers, workspaces } from '@repo/database';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { hc } from 'hono/client';
import { receive } from '../../src/modules/inbox/messages';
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

// Synthetic customers only: invented numbers and message text.
const CUSTOMERS = [
  { phone: '919876543210', text: 'Blue kurta order', at: '2026-05-01T10:00:00Z' },
  { phone: '918888877777', text: 'Refund please', at: '2026-05-02T10:00:00Z' },
  { phone: '917777766666', text: 'Blue saree size', at: '2026-05-03T10:00:00Z' },
];

// One tenant with three customer threads on three different days.
async function tenant() {
  const base = await inboxTenant(test.db);
  const ids: string[] = [];
  for (const customer of CUSTOMERS) {
    const row = await receive(base.workspaceId, test.db, {
      channelId: base.channelId,
      identityRef: customer.phone,
      kind: 'text',
      content: customer.text,
      providerMessageId: randomUUID(),
      origin: 'customer',
      providerCreatedAt: new Date(customer.at),
    });
    if (row.status !== 'inserted') throw new Error('Fixture failed');
    ids.push(row.conversationId);
  }
  return { ...base, ids };
}
type Fixture = Awaited<ReturnType<typeof tenant>>;

async function addUser() {
  const token = randomUUID().replaceAll('-', '').slice(0, 16);
  const [user] = await test.db
    .insert(users)
    .values({ email: token + '@example.test', name: 'Other', username: 'other_' + token })
    .returning();
  return user!.id;
}

// Mounts the real routes and records every URL the test requests, so no URL can hide a search term.
function mount(
  t: Omit<Fixture, 'ids'>,
  sessionUserId = t.userId,
  gap: () => Promise<unknown> = async () => {}
) {
  const urls: string[] = [];
  const app = new Hono().route(
    '/',
    createInboxRoutes({
      db: test.db,
      outbound: createOutbound(true),
      getSessionUser: async () => ({ id: sessionUserId, name: 'Seller', role: 'user' }),
      findMembership: async (id) => {
        if (id !== t.workspaceId) return null;
        const claim = { memberId: t.memberId, role: WorkspaceRole.OWNER };
        await gap();
        return claim;
      },
    })
  );
  const path = '/api/workspaces/' + t.workspaceId + '/inbox/search';
  const search = (body: unknown) => {
    urls.push(path);
    return app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  };
  return { search, urls, app };
}

// Names the people in a page by their synthetic phone digits.
const phonesOf = (items: { contact: { id: string }; id: string }[], t: Fixture) =>
  items.map((item) => t.ids.indexOf(item.id));

describe('POST /inbox/search over real Postgres', () => {
  it('finds by message text and by phone digits, ignores case and separators, and never puts the term in a URL', async () => {
    const t = await tenant();
    const { search, urls } = mount(t);
    const byText = await (await search({ q: 'BLUE' })).json();
    expect(phonesOf(byText.items, t).sort()).toEqual([0, 2]);
    const byPhone = await (await search({ q: '+91 98765' })).json();
    expect(phonesOf(byPhone.items, t)).toEqual([0]);
    const none = await (await search({ q: 'zzz' })).json();
    expect(none.items).toEqual([]);
    expect(none.cursor).toBeNull();
    // Counts ignore the search.
    expect(byText.counts).toMatchObject({ all: 3 });
    expect(none.counts).toMatchObject({ all: 3 });
    expect(urls.every((url) => !/[?=]|blue|98765|zzz/i.test(url))).toBe(true);
  });

  it('composes the search with tab and plain dates by AND, newest first', async () => {
    const t = await tenant();
    const { search } = mount(t);
    const dated = await (await search({ q: 'blue', from: '2026-05-02' })).json();
    expect(phonesOf(dated.items, t)).toEqual([2]);
    const before = await (await search({ q: 'blue', to: '2026-05-02' })).json();
    expect(phonesOf(before.items, t)).toEqual([0]);
    const unreadOnly = await (await search({ q: 'refund', tab: 'unread' })).json();
    expect(phonesOf(unreadOnly.items, t)).toEqual([1]);
    const resolved = await (await search({ q: 'blue', tab: 'resolved' })).json();
    expect(resolved.items).toEqual([]);
    const ordered = await (await search({ q: 'blue' })).json();
    expect(phonesOf(ordered.items, t)).toEqual([2, 0]);
  });

  it('pages with a bounded keyset cursor without duplicates or gaps, and refuses a forged one', async () => {
    const t = await tenant();
    const { search } = mount(t);
    const first = await (await search({ q: 'blue', limit: 1 })).json();
    expect(first.items).toHaveLength(1);
    expect(first.cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(first.cursor.length).toBeLessThanOrEqual(256);
    const second = await (await search({ q: 'blue', limit: 1, cursor: first.cursor })).json();
    expect(second.items).toHaveLength(1);
    expect(second.cursor).toBeNull();
    expect(phonesOf([...first.items, ...second.items], t)).toEqual([2, 0]);
    for (const cursor of ['e30', 'not a token!', 'a'.repeat(257)]) {
      const response = await search({ q: 'blue', cursor });
      expect(response.status).toBe(422);
    }
  });

  it('never returns another tenant, even for a term that only they hold', async () => {
    const t = await tenant();
    const other = await inboxTenant(test.db);
    const secret = await receive(other.workspaceId, test.db, {
      channelId: other.channelId,
      identityRef: '916666655555',
      kind: 'text',
      content: 'Other tenant secret',
      providerMessageId: randomUUID(),
      origin: 'customer',
      providerCreatedAt: new Date('2026-05-04T10:00:00Z'),
    });
    expect(secret.status).toBe('inserted');
    const { search } = mount(t);
    expect((await (await search({ q: 'secret' })).json()).items).toEqual([]);
    expect((await (await search({ q: '66655' })).json()).items).toEqual([]);
    const own = mount(other);
    expect((await (await own.search({ q: 'secret' })).json()).items).toHaveLength(1);
  });

  it('reads in one read-only repeatable-read snapshot', async () => {
    const t = await tenant();
    const { search } = mount(t);
    const spy = jest.spyOn(test.db, 'transaction');
    try {
      expect((await search({ q: 'blue' })).status).toBe(200);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0]![1]).toEqual({
        isolationLevel: 'repeatable read',
        accessMode: 'read only',
      });
    } finally {
      spy.mockRestore();
    }
  });

  it.each([
    [
      'removal',
      (t: Fixture) =>
        test.db
          .update(workspaceMembers)
          .set({ removedAt: new Date() })
          .where(eq(workspaceMembers.id, t.memberId)),
    ],
    [
      'rebinding to another account',
      async (t: Fixture) =>
        test.db
          .update(workspaceMembers)
          .set({ userId: await addUser() })
          .where(eq(workspaceMembers.id, t.memberId)),
    ],
    [
      'suspension of the workspace',
      (t: Fixture) =>
        test.db
          .update(workspaces)
          .set({ status: WorkspaceStatus.DELETING })
          .where(eq(workspaces.id, t.workspaceId)),
    ],
  ])(
    'refuses the search when a %s commits after the middleware answered',
    async (_label, change) => {
      const t = await tenant();
      let changed = false;
      const { search } = mount(t, t.userId, async () => {
        if (!changed) await change(t);
        changed = true;
      });
      const response = await search({ q: 'blue' });
      expect(response.status).toBe(404);
      expect((await response.json()).error.code).toBe('workspace_not_found');
      expect(response.headers.get('cache-control')).toBe('private, no-store');
    }
  );

  it('refuses a session user that is not the member the middleware named', async () => {
    const t = await tenant();
    const { search } = mount(t, await addUser());
    const response = await search({ q: 'blue' });
    expect(response.status).toBe(404);
    expect((await response.json()).error.code).toBe('workspace_not_found');
  });

  it('answers the typed Hono client exactly as the Expo helper sends it, and pages by the cursor it is given', async () => {
    const t = await tenant();
    const { app, urls } = mount(t);
    // The client calls the real routes; the init is what the Expo helper passes (cache and signal, no headers of its own).
    const requested: string[] = [];
    const client = hc<typeof app>('http://api.test', {
      fetch: (input: RequestInfo | URL, init?: RequestInit) => {
        requested.push(String(input));
        return app.request(String(input), init);
      },
    });
    const search = (json: { q: string; limit?: number; cursor?: string }) =>
      client.api.workspaces[':workspaceId'].inbox.search.$post(
        { param: { workspaceId: t.workspaceId }, json },
        { init: { cache: 'no-store', signal: new AbortController().signal } }
      );
    const first = await search({ q: 'blue', limit: 1 });
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('private, no-store');
    const firstPage = await first.json();
    if (!('cursor' in firstPage) || !firstPage.cursor) throw new Error('Expected a cursor');
    const second = await search({ q: 'blue', limit: 1, cursor: firstPage.cursor });
    expect(second.status).toBe(200);
    const secondPage = await second.json();
    if (!('items' in secondPage)) throw new Error('Expected items');
    expect(phonesOf([...firstPage.items, ...secondPage.items], t)).toEqual([2, 0]);
    expect(requested.every((url) => !/[?=]|blue|cursor/i.test(url))).toBe(true);
    expect(urls).toEqual([]);
  });

  it('keeps answering the list route with its own results, untouched by the search route', async () => {
    const t = await tenant();
    const { app } = mount(t);
    const response = await app.request('/api/workspaces/' + t.workspaceId + '/inbox/conversations');
    expect(response.status).toBe(200);
    expect((await response.json()).items).toHaveLength(3);
  });
});
