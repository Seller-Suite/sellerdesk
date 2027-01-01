import { InboxTab } from '@repo/contracts';

import { ApiError, createApiClient, listInboxConversations } from '../src';

const WORKSPACE_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const CHANNEL_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CONVERSATION_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const CONTACT_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const MEMBER_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const TOKEN = 'abc_DEF-123';

const item = {
  id: CONVERSATION_ID,
  channelId: CHANNEL_ID,
  channelType: 'whatsapp',
  contact: { id: CONTACT_ID, displayName: 'TEST-ONLY Contact', handle: null, phone: null },
  customer: null,
  status: 'open',
  needsAction: false,
  needsActionReason: null,
  unreadCount: 0,
  sortAt: '2026-01-01T00:00:00.000Z',
  lastMessagePreview: 'TEST-ONLY hello',
  lastMessageKind: 'text',
  lastMessageDirection: 'incoming',
  version: 1,
};
const counts = { all: 1, unread: 0, needsAction: 0, resolved: 0, currentMemberId: MEMBER_ID };
const page = { items: [item], cursor: TOKEN, counts };

/** Builds the real typed client around a synthetic response. */
function createClient(response: Response) {
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
    async () => response
  );
  return { client: createApiClient('http://api.test', { fetch: fetchMock }), fetchMock };
}

describe('listInboxConversations', () => {
  it('reads only this workspace, sends the supported filters, abort signal and no-store, and validates the page', async () => {
    const { client, fetchMock } = createClient(Response.json(page));
    const controller = new AbortController();
    await expect(
      listInboxConversations(
        client,
        WORKSPACE_ID,
        {
          limit: 10,
          cursor: TOKEN,
          tab: InboxTab.NEEDS_ACTION,
          q: '  maya  ',
          channelId: CHANNEL_ID,
          from: '2026-01-01',
          to: '2026-02-01',
        },
        { signal: controller.signal }
      )
    ).resolves.toMatchObject({ cursor: TOKEN, counts });
    const [url, init] = fetchMock.mock.calls[0]!;
    const parsed = new URL(String(url));
    expect(parsed.pathname).toBe(`/api/workspaces/${WORKSPACE_ID}/inbox/conversations`);
    expect(Object.fromEntries(parsed.searchParams)).toEqual({
      limit: '10',
      cursor: TOKEN,
      tab: 'needs_action',
      q: 'maya',
      channelId: CHANNEL_ID,
      from: '2026-01-01',
      to: '2026-02-01',
    });
    expect(init?.signal).toBe(controller.signal);
    expect(init?.cache).toBe('no-store');
  });

  it('sends only the default page size when nothing is chosen, and no date conversion', async () => {
    const { client, fetchMock } = createClient(Response.json({ ...page, cursor: null }));
    await listInboxConversations(client, WORKSPACE_ID);
    const parsed = new URL(String(fetchMock.mock.calls[0]![0]));
    expect(Object.fromEntries(parsed.searchParams)).toEqual({ limit: '30' });
  });

  it.each([
    ['assigneeId', { assigneeId: CHANNEL_ID }],
    ['label', { label: 'vip' }],
    ['priority', { priority: 'high' }],
    ['an unknown key', { status: 'open' }],
  ])('refuses %s locally and sends nothing', async (_name, extra) => {
    const { client, fetchMock } = createClient(Response.json(page));
    await expect(
      listInboxConversations(client, WORKSPACE_ID, extra as never)
    ).rejects.toBeInstanceOf(Error);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['a non-uuid channel', { channelId: 'not-a-uuid' }],
    ['an impossible date', { from: '2026-02-30' }],
    ['a date-time instead of a date', { from: '2026-01-01T00:00:00.000Z' }],
    ['a non-date', { to: 'yesterday' }],
    ['an equal range', { from: '2026-01-01', to: '2026-01-01' }],
    ['a reversed range', { from: '2026-02-01', to: '2026-01-01' }],
    ['a short search', { q: 'ab' }],
    ['a blank search', { q: '    ' }],
    ['a long search', { q: 'a'.repeat(101) }],
    ['a NUL search', { q: 'ab\0c' }],
    ['an unknown tab', { tab: 'open' }],
    ['an over-limit page', { limit: 101 }],
    ['a zero page', { limit: 0 }],
    ['a malformed cursor', { cursor: 'not base64url!' }],
    ['an over-long cursor', { cursor: 'a'.repeat(257) }],
  ])('rejects %s before any request', async (_name, bad) => {
    const { client, fetchMock } = createClient(Response.json(page));
    await expect(listInboxConversations(client, WORKSPACE_ID, bad as never)).rejects.toBeInstanceOf(
      Error
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([401, 403, 404, 422])('throws an ApiError carrying the %s answer', async (status) => {
    const { client } = createClient(
      Response.json(
        { error: { code: 'validation_failed', message: 'Check the request.' } },
        { status }
      )
    );
    await expect(listInboxConversations(client, WORKSPACE_ID, {})).rejects.toMatchObject({
      status,
      code: 'validation_failed',
    });
    await expect(listInboxConversations(client, WORKSPACE_ID, {})).rejects.toBeInstanceOf(ApiError);
  });

  it('turns an unreadable failure body into a generic ApiError', async () => {
    const { client } = createClient(new Response('nope', { status: 500 }));
    await expect(listInboxConversations(client, WORKSPACE_ID)).rejects.toMatchObject({
      status: 500,
      code: 'unknown_error',
    });
  });

  it.each([
    ['a malformed item', { ...page, items: [{ id: CONVERSATION_ID }] }],
    ['a missing cursor field', { items: [], counts }],
    ['malformed counts', { ...page, counts: { all: 1 } }],
    ['more items than the largest page', { ...page, items: Array(101).fill(item) }],
  ])('rejects a success body with %s', async (_name, body) => {
    const { client } = createClient(Response.json(body));
    await expect(listInboxConversations(client, WORKSPACE_ID)).rejects.toBeInstanceOf(Error);
  });

  it('does not decode a retired successful private answer', async () => {
    let release!: (value: Response) => void;
    const response = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const fetchMock = jest.fn(() => response);
    const client = createApiClient('http://api.test', { fetch: fetchMock });
    let current = true;
    const pending = listInboxConversations(client, WORKSPACE_ID, {}, { isCurrent: () => current });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    current = false;
    const answer = Response.json(page);
    const decode = jest.spyOn(answer, 'json');
    release(answer);
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(decode).not.toHaveBeenCalled();
  });

  it('retires a successful answer during decode without keeping data', async () => {
    let release!: (value: unknown) => void;
    const body = new Promise<unknown>((resolve) => {
      release = resolve;
    });
    const response = new Response(null);
    let started!: () => void;
    const decoding = new Promise<void>((resolve) => {
      started = resolve;
    });
    const decode = jest.spyOn(response, 'json').mockImplementation(() => {
      started();
      return body;
    });
    const { client } = createClient(response);
    let current = true;
    const pending = listInboxConversations(client, WORKSPACE_ID, {}, { isCurrent: () => current });
    await decoding;
    expect(decode).toHaveBeenCalledTimes(1);
    current = false;
    release(page);
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('passes the abort through to the transport', async () => {
    const fetchMock = jest.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError'))
        );
      });
    });
    const client = createApiClient('http://api.test', { fetch: fetchMock });
    const controller = new AbortController();
    const pending = listInboxConversations(client, WORKSPACE_ID, {}, { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('names the selected member in a header and accepts a page for that member, in any letter case', async () => {
    const { client, fetchMock } = createClient(Response.json(page));
    await expect(
      listInboxConversations(
        client,
        WORKSPACE_ID,
        {},
        { expectedMemberId: MEMBER_ID.toUpperCase() }
      )
    ).resolves.toMatchObject({ counts });
    const init = fetchMock.mock.calls[0]![1]!;
    expect(new Headers(init.headers).get('x-expected-member-id')).toBe(MEMBER_ID.toUpperCase());
  });

  it('sends no member header and checks no member when none is named', async () => {
    const { client, fetchMock } = createClient(Response.json(page));
    await listInboxConversations(client, WORKSPACE_ID, {});
    expect(new Headers(fetchMock.mock.calls[0]![1]!.headers).has('x-expected-member-id')).toBe(
      false
    );
  });

  it('refuses a page that names another member as a workspace not found', async () => {
    const other = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
    const { client } = createClient(Response.json(page));
    await expect(
      listInboxConversations(client, WORKSPACE_ID, {}, { expectedMemberId: other })
    ).rejects.toMatchObject({ status: 404, code: 'workspace_not_found' });
  });
});
