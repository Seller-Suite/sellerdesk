import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { WorkspaceRole } from '@repo/contracts';
import { Hono } from 'hono';
import { createInboxRoutes } from '../../src/modules/inbox/routes';
import { receive } from '../../src/modules/inbox/messages';
import { retryMessage, sendMessage } from '../../src/modules/inbox/outbound';
import { inboxTenant } from '../utils/inboxFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

describe('Inbox HTTP routes', () => {
  let test: TestDatabase;
  beforeAll(async () => {
    test = await createTestDatabase();
  });
  afterAll(async () => {
    await test?.dispose();
  });
  // Run synthetic receipts through the production projection before reading through Hono.
  async function fixture() {
    const { db } = test;
    const { workspaceId, channelId, memberId } = await inboxTenant(db);
    const onChange = jest.fn();
    const app = new Hono().route(
      '/',
      createInboxRoutes({
        db,
        outbound: { sendMessage, retryMessage },
        onChange,
        getSessionUser: async () => ({ id: 'user', name: 'Seller', role: 'user' }),
        findMembership: async (id) =>
          id === workspaceId ? { memberId, role: WorkspaceRole.AGENT } : null,
      })
    );
    const base = '/api/workspaces/' + workspaceId + '/inbox';
    async function insert(identityRef = '919999999999') {
      const row = await receive(workspaceId, db, {
        channelId,
        identityRef,
        kind: 'text',
        content: 'Hello world',
        providerMessageId: randomUUID(),
        origin: 'customer',
        providerCreatedAt: new Date('2026-05-01T19:00:00Z'),
      });
      if (row.status !== 'inserted') throw new Error('Receipt failed');
      return row;
    }
    const first = await insert();
    const thread = base + '/conversations/' + first.conversationId;
    const post = (path: string, body?: unknown) =>
      app.request(thread + path, {
        method: path === '/needs-action' ? 'PUT' : 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    return { app, base, thread, memberId, first, insert, post, onChange };
  }
  it('pages tied conversations and uses workspace midnight while counts ignore filters', async () => {
    const { app, base, memberId, insert } = await fixture();
    await insert('918888888888');
    const path =
      base + '/conversations?tab=needs_action&limit=1&from=2026-05-02&to=2026-05-03&q=hello';
    const page = await (await app.request(path)).json();
    expect(page.counts).toEqual({
      currentMemberId: memberId,
      all: 2,
      unread: 2,
      needsAction: 2,
      resolved: 0,
    });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).not.toHaveProperty('searchText');
    const next = await (await app.request(path + '&cursor=' + page.cursor)).json();
    expect(next.items[0].id).not.toBe(page.items[0].id);
    expect(next.cursor).toBeNull();
    expect(await (await app.request(base + '/counts')).json()).toEqual(page.counts);
    expect(await (await app.request(base + '/conversations?q=absent')).json()).toEqual({
      items: [],
      cursor: null,
      counts: page.counts,
    });
  });
  it('pages messages, preserves forced unread on arrival and advances concurrent reads monotonically', async () => {
    const { app, thread, first, insert, post } = await fixture();
    const second = await insert();
    const path = thread + '/timeline?limit=1';
    const page = await (await app.request(path)).json();
    expect(page.items[0]).not.toHaveProperty('seq');
    expect(page.items[0].message).not.toHaveProperty('seq');
    expect(page.items[0].message.id).toBe(second.id);
    expect(page.items[0].message).not.toHaveProperty('providerMessageId');
    expect(
      (await (await app.request(path + '&cursor=' + page.cursor)).json()).items[0].message.id
    ).toBe(first.id);
    expect((await post('/unread')).status).toBe(200);
    expect((await post('/read', { source: 'arrival', throughMessageId: first.id })).status).toBe(
      200
    );
    expect(await (await app.request(thread)).json()).toMatchObject({
      forcedUnread: true,
      needsActionReason: 'customer_waiting',
      window: { state: 'expired', expiresAt: '2026-05-02T18:55:00.000Z' },
    });
    const results = await Promise.all(
      [second, first].map((m) => post('/read', { source: 'open', throughMessageId: m.id }))
    );
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    const detail = await (await app.request(thread)).json();
    expect(detail).not.toHaveProperty('lastReadSeq');
    expect(detail).not.toHaveProperty('lastIncomingSeq');
    expect(detail).toMatchObject({
      forcedUnread: false,
      unreadCount: 0,
      lastReadMessageId: second.id,
    });
  });
  it('keeps a concurrent commit out of an in-progress page until refresh', async () => {
    const { app, thread, insert, first } = await fixture();
    const transaction = test.db.transaction.bind(test.db);
    const spy = jest.spyOn(test.db, 'transaction').mockImplementationOnce((read, config) =>
      transaction(async (tx) => {
        // Fix the reader snapshot before the writer commits on another connection.
        await tx.execute(sql`select 1`);
        await insert();
        return read(tx);
      }, config)
    );
    try {
      const path = thread + '/timeline';
      const page = await (await app.request(path)).json();
      expect(page.items).toHaveLength(1);
      expect(page.items[0].message.id).toBe(first.id);
      expect((await (await app.request(path)).json()).items).toHaveLength(2);
    } finally {
      spy.mockRestore();
    }
  });
  it('returns success when a postcommit hint fails', async () => {
    const { app, thread, post, onChange } = await fixture();
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      onChange.mockRejectedValueOnce(new Error('offline'));
      expect((await post('/status', { status: 'resolved' })).status).toBe(200);
      expect(await (await app.request(thread)).json()).toMatchObject({ status: 'resolved' });
      expect(warning).toHaveBeenCalledTimes(1);
    } finally {
      warning.mockRestore();
    }
  });
  it('isolates tenant resources and publishes only committed commands', async () => {
    const { app, base, post, onChange } = await fixture();
    const other = await fixture();
    const path = base + '/conversations/' + other.first.conversationId;
    expect((await app.request(path)).status).toBe(404);
    expect((await app.request(path + '/timeline')).status).toBe(404);
    expect((await app.request(path + '/unread', { method: 'POST' })).status).toBe(404);
    expect((await post('/read', { source: 'open', throughMessageId: other.first.id })).status).toBe(
      404
    );
    expect((await post('/status', { status: 'resolved' })).status).toBe(200);
    expect((await post('/needs-action', { value: true })).status).toBe(422);
    expect((await post('/status', { status: 'open' })).status).toBe(200);
    expect((await post('/needs-action', { value: true })).status).toBe(200);
    expect(onChange).toHaveBeenCalledTimes(3);
  });
});
