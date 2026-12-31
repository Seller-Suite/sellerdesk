import {
  getInboxConversation,
  listInboxTimeline,
  markInboxConversationRead,
  searchInboxConversations,
} from '@/inbox/received/api';
import { ApiError, listInboxConversations, type ApiClient } from '@repo/api-client';
import { InboxTab } from '@repo/contracts';

import {
  buildConversation,
  buildMessage,
  createFakeInbox,
  uuid,
} from '../../utils/fakeInboxServer';

const WORKSPACE = uuid(7001);

// The fake speaks the same route shape as the Hono client the fetchers call.
function setup() {
  const fake = createFakeInbox();
  const item = buildConversation(1);
  fake.addConversation(WORKSPACE, { item, messages: [buildMessage(1, item.id)] });
  return { fake, item, client: fake.client as unknown as ApiClient };
}

describe('inbox fetchers', () => {
  it('lists conversations with the filters, the cursor and the counts the server sent', async () => {
    const { fake, item, client } = setup();
    const page = await listInboxConversations(client, WORKSPACE, {
      limit: 25,
      tab: InboxTab.UNREAD,
      q: 'hello',
    });
    expect(page.items).toHaveLength(1);
    const none = await listInboxConversations(client, WORKSPACE, { limit: 25, q: 'zzz' });
    expect(none.items).toEqual([]);
    expect(page.counts).toMatchObject({ all: 1, unread: 1 });
    expect(fake.callsOf('list')[0]).toMatchObject({ tab: 'unread', q: 'hello', limit: '25' });
    const all = await listInboxConversations(client, WORKSPACE, { limit: 25 });
    expect(all.items[0]?.id).toBe(item.id);
    expect(all.cursor).toBeNull();
  });

  it('reads detail and timeline and keeps only contract fields', async () => {
    const { item, client } = setup();
    expect((await getInboxConversation(client, WORKSPACE, item.id)).window.state).toBe('open');
    const timeline = await listInboxTimeline(client, WORKSPACE, item.id, { limit: 30 });
    expect(timeline.items).toHaveLength(1);
    expect(timeline.cursor).toBeNull();
  });

  it('records a read as an open through the given message', async () => {
    const { fake, item, client } = setup();
    await markInboxConversationRead(client, WORKSPACE, item.id, { throughMessageId: uuid(1001) });
    expect(fake.callsOf('read')[0]).toMatchObject({ source: 'open', throughMessageId: uuid(1001) });
  });

  it('turns an unknown workspace or conversation into an ApiError that carries the status', async () => {
    const { item, client } = setup();
    const missing = uuid(8000);
    await expect(listInboxConversations(client, missing, { limit: 25 })).rejects.toMatchObject({
      status: 404,
    });
    await expect(getInboxConversation(client, WORKSPACE, missing)).rejects.toBeInstanceOf(ApiError);
    await expect(
      listInboxTimeline(client, WORKSPACE, missing, { limit: 30 })
    ).rejects.toBeInstanceOf(ApiError);
    await expect(
      markInboxConversationRead(client, missing, item.id, { throughMessageId: uuid(1001) })
    ).rejects.toBeInstanceOf(ApiError);
  });

  it('rejects a malformed or over-sharing body instead of showing it', async () => {
    const { client } = setup();
    const broken = client as unknown as {
      api: { workspaces: { ':workspaceId': { inbox: { conversations: { $get: unknown } } } } };
    };
    broken.api.workspaces[':workspaceId'].inbox.conversations.$get = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ items: [{ id: 'not-a-uuid' }], cursor: null, counts: {} }),
    });
    await expect(listInboxConversations(client, WORKSPACE, { limit: 25 })).rejects.toThrow();
    broken.api.workspaces[':workspaceId'].inbox.conversations.$get = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        items: [],
        cursor: 'bad cursor!',
        counts: { all: 0, unread: 0, needsAction: 0, resolved: 0, currentMemberId: uuid(900) },
      }),
    });
    await expect(listInboxConversations(client, WORKSPACE, { limit: 25 })).rejects.toThrow();
  });

  it('searches with the term in the JSON body only, the cache bypassed, and the workspace from the path', async () => {
    const { fake, client } = setup();
    const page = await searchInboxConversations(client, WORKSPACE, {
      q: ' Hello ',
      limit: 25,
      tab: InboxTab.UNREAD,
      from: '2026-01-01',
    });
    expect(page.items).toHaveLength(1);
    expect(page.counts).toMatchObject({ all: 1 });
    expect(fake.callsOf('search')[0]).toMatchObject({
      workspaceId: WORKSPACE,
      q: 'Hello',
      limit: 25,
      tab: 'unread',
      from: '2026-01-01',
    });
    expect(fake.callsOf('list')).toHaveLength(0);
  });

  it('asks for no caching and passes the abort signal to the request', async () => {
    const post = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        items: [],
        cursor: null,
        counts: { all: 0, unread: 0, needsAction: 0, resolved: 0, currentMemberId: uuid(900) },
      }),
    }));
    const client = {
      api: { workspaces: { ':workspaceId': { inbox: { search: { $post: post } } } } },
    } as unknown as ApiClient;
    const controller = new AbortController();
    await searchInboxConversations(
      client,
      WORKSPACE,
      { q: 'asha', limit: 5 },
      {
        signal: controller.signal,
      }
    );
    const [args, options] = post.mock.calls[0] as unknown as [
      { param: unknown; json: unknown },
      { init: { cache: string; signal: AbortSignal } },
    ];
    expect(args).toEqual({ param: { workspaceId: WORKSPACE }, json: { q: 'asha', limit: 5 } });
    expect(options.init.cache).toBe('no-store');
    expect(options.init.signal).toBe(controller.signal);
  });

  it.each([
    ['a term of two characters', { q: 'ab', limit: 25 }],
    ['a term of 101 characters', { q: 'a'.repeat(101), limit: 25 }],
    ['a term with a NUL', { q: 'ab\0c', limit: 25 }],
    ['an unknown key', { q: 'asha', limit: 25, offset: 3 }],
    ['an over-large limit', { q: 'asha', limit: 101 }],
    ['dates in the wrong order', { q: 'asha', from: '2026-02-02', to: '2026-02-01' }],
  ])('refuses %s before anything is sent', async (_label, request) => {
    const { fake, client } = setup();
    await expect(searchInboxConversations(client, WORKSPACE, request as never)).rejects.toThrow();
    expect(fake.calls).toHaveLength(0);
  });

  it('turns a refusal into an ApiError that carries the status, and never falls back to a GET', async () => {
    const { fake, client } = setup();
    await expect(
      searchInboxConversations(client, uuid(8000), { q: 'asha', limit: 25 })
    ).rejects.toMatchObject({ status: 404 });
    fake.failNext('search', 1, 401, 'unauthorized');
    await expect(
      searchInboxConversations(client, WORKSPACE, { q: 'asha', limit: 25 })
    ).rejects.toMatchObject({ status: 401 });
    expect(fake.callsOf('list')).toHaveLength(0);
  });

  it('rejects a malformed or over-sharing search answer instead of showing it', async () => {
    const { client } = setup();
    const broken = client as unknown as {
      api: { workspaces: { ':workspaceId': { inbox: { search: { $post: unknown } } } } };
    };
    broken.api.workspaces[':workspaceId'].inbox.search.$post = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ items: [{ id: 'not-a-uuid' }], cursor: null, counts: {} }),
    });
    await expect(
      searchInboxConversations(client, WORKSPACE, { q: 'asha', limit: 25 })
    ).rejects.toThrow();
  });
});
