import { createApiClient, listApprovedTemplates } from '../src';

const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';
const CHANNEL_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_CHANNEL_ID = '33333333-3333-4333-8333-333333333333';

const template = {
  id: '44444444-4444-4444-8444-444444444444',
  revision: '2026-05-01T10:00:00.000Z',
  name: 'test_only_greeting',
  language: 'en',
  category: null,
  headerText: null,
  bodyText: 'Hello {{1}}',
  footerText: null,
  buttons: [],
  parameterCount: 1,
  sendable: true,
  unsupportedReason: null,
};
const page = (channelId = CHANNEL_ID) => ({
  channel: { id: channelId, type: 'whatsapp', status: 'connected' },
  items: [template],
  cursor: null,
  languages: ['en'],
  lastSyncedAt: null,
});

/** A real typed transport with disposable mock data. */
function setup(response: Response) {
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
    async () => response
  );
  return { client: createApiClient('http://api.test', { fetch: fetchMock }), fetchMock };
}

describe('listApprovedTemplates', () => {
  it('reads the selected channel with scoped filters, abort and no-store', async () => {
    const { client, fetchMock } = setup(Response.json(page()));
    const signal = new AbortController().signal;
    await expect(
      listApprovedTemplates(
        client,
        WORKSPACE_ID,
        CHANNEL_ID,
        { name: 'test_only_greeting', language: 'en_US', q: ' greet ', limit: 25 },
        { signal }
      )
    ).resolves.toEqual(page());
    const [url, init] = fetchMock.mock.calls[0]!;
    const parsed = new URL(String(url));
    expect(parsed.pathname).toBe(
      `/api/workspaces/${WORKSPACE_ID}/inbox/channels/${CHANNEL_ID}/templates`
    );
    expect(Object.fromEntries(parsed.searchParams)).toEqual({
      name: 'test_only_greeting',
      language: 'en_US',
      q: 'greet',
      limit: '25',
    });
    expect(init).toMatchObject({ method: 'GET', signal, cache: 'no-store' });
  });

  it('sends no empty filters and passes the page token back unchanged', async () => {
    const { client, fetchMock } = setup(Response.json(page()));
    await listApprovedTemplates(client, WORKSPACE_ID, CHANNEL_ID, {
      language: '',
      q: '   ',
      cursor: 'abc_-123',
    });
    expect(new URL(String(fetchMock.mock.calls[0]![0])).search).toBe('?cursor=abc_-123');
  });

  it('rejects invalid filters before any network call', async () => {
    const { client, fetchMock } = setup(Response.json(page()));
    for (const filters of [
      { limit: 0 },
      { name: 'x'.repeat(513) },
      { limit: 101 },
      { q: 'x'.repeat(101) },
      { cursor: '!!' },
    ])
      await expect(
        listApprovedTemplates(client, WORKSPACE_ID, CHANNEL_ID, filters)
      ).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('preserves typed errors and never turns them into data', async () => {
    for (const [status, code] of [
      [403, 'forbidden'],
      [404, 'channel_not_found'],
      [401, 'unauthorized'],
    ] as const) {
      const { client } = setup(Response.json({ error: { code, message: 'No' } }, { status }));
      await expect(listApprovedTemplates(client, WORKSPACE_ID, CHANNEL_ID)).rejects.toMatchObject({
        status,
        code,
      });
    }
  });

  it('refuses a reply for another channel and a reply with extra provider fields', async () => {
    const mixedUp = setup(Response.json(page(OTHER_CHANNEL_ID)));
    await expect(listApprovedTemplates(mixedUp.client, WORKSPACE_ID, CHANNEL_ID)).rejects.toThrow(
      'another channel'
    );
    const malformed = setup(Response.json({ ...page(), items: [{ id: 'not-a-uuid' }] }));
    await expect(
      listApprovedTemplates(malformed.client, WORKSPACE_ID, CHANNEL_ID)
    ).rejects.toThrow();
  });
});
