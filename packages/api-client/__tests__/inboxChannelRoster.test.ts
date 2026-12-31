import { ApiError, createApiClient, listInboxChannelRoster } from '../src';

const WORKSPACE_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const OTHER_WORKSPACE_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const CHANNEL_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TOKEN = 'abc_DEF-123';

const channel = {
  id: CHANNEL_ID,
  type: 'whatsapp',
  displayName: 'TEST-ONLY Shop',
  status: 'connected',
};
const page = { workspaceId: WORKSPACE_ID, items: [channel], cursor: TOKEN };

/** Builds the real typed client around a synthetic response. */
function createClient(response: Response) {
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
    async () => response
  );
  return { client: createApiClient('http://api.test', { fetch: fetchMock }), fetchMock };
}

describe('listInboxChannelRoster', () => {
  it('reads only this workspace with a bounded page, the abort signal and no-store, and validates the page', async () => {
    const { client, fetchMock } = createClient(Response.json(page));
    const controller = new AbortController();
    await expect(
      listInboxChannelRoster(
        client,
        WORKSPACE_ID,
        { limit: 10, cursor: TOKEN },
        { signal: controller.signal }
      )
    ).resolves.toEqual(page);
    const [url, init] = fetchMock.mock.calls[0]!;
    const parsed = new URL(String(url));
    expect(parsed.pathname).toBe(`/api/workspaces/${WORKSPACE_ID}/inbox/channels`);
    expect([...parsed.searchParams.keys()].sort()).toEqual(['cursor', 'limit']);
    expect(parsed.searchParams.get('limit')).toBe('10');
    expect(init?.cache).toBe('no-store');
    expect(init?.signal).toBe(controller.signal);
    expect(init?.method).toBe('GET');
  });

  it('asks for the largest page by default and sends no cursor', async () => {
    const { client, fetchMock } = createClient(Response.json({ ...page, cursor: null }));
    await listInboxChannelRoster(client, WORKSPACE_ID);
    const parsed = new URL(String(fetchMock.mock.calls[0]![0]));
    expect(parsed.searchParams.get('limit')).toBe('50');
    expect(parsed.searchParams.has('cursor')).toBe(false);
  });

  it('rejects an unsupported or oversized request before sending anything', async () => {
    const { client, fetchMock } = createClient(Response.json(page));
    const bad: unknown[] = [
      { channelId: CHANNEL_ID },
      { q: 'shop' },
      { limit: 0 },
      { limit: 51 },
      { limit: 1.5 },
      { cursor: 'not a token!' },
      { cursor: 'a'.repeat(257) },
    ];
    for (const request of bad) {
      await expect(
        listInboxChannelRoster(client, WORKSPACE_ID, request as never)
      ).rejects.toBeDefined();
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a response that carries any field beyond the four public ones', async () => {
    for (const extra of [
      { providerIdentityRef: 'x' },
      { handle: '@x' },
      { createdAt: '2026-01-01T00:00:00.000Z' },
      { statusReason: 'x' },
    ]) {
      const { client } = createClient(
        Response.json({ ...page, items: [{ ...channel, ...extra }] })
      );
      await expect(listInboxChannelRoster(client, WORKSPACE_ID)).rejects.toBeDefined();
    }
    const { client } = createClient(Response.json({ ...page, extra: true }));
    await expect(listInboxChannelRoster(client, WORKSPACE_ID)).rejects.toBeDefined();
  });

  it('refuses a malformed channel, an unknown type or status, and an oversized or invalid cursor', async () => {
    const bodies = [
      { ...page, items: [{ ...channel, id: 'nope' }] },
      { ...page, items: [{ ...channel, type: 'telegram' }] },
      { ...page, items: [{ ...channel, status: 'paused' }] },
      { ...page, items: [{ ...channel, displayName: '' }] },
      { ...page, items: [{ ...channel, displayName: 'x'.repeat(121) }] },
      { ...page, cursor: 'a'.repeat(513) },
      { ...page, items: Array.from({ length: 51 }, () => channel) },
    ];
    for (const body of bodies) {
      const { client } = createClient(Response.json(body));
      await expect(listInboxChannelRoster(client, WORKSPACE_ID)).rejects.toBeDefined();
    }
  });

  it('refuses an answer that names another workspace', async () => {
    const { client } = createClient(Response.json({ ...page, workspaceId: OTHER_WORKSPACE_ID }));
    await expect(listInboxChannelRoster(client, WORKSPACE_ID)).rejects.toThrow(
      'Unexpected channel roster workspace.'
    );
  });

  it.each([
    [401, 'unauthorized'],
    [403, 'forbidden'],
    [404, 'workspace_not_found'],
    [422, 'validation_failed'],
  ])('throws an ApiError for a %i answer', async (status, code) => {
    const { client } = createClient(Response.json({ error: { code, message: 'No.' } }, { status }));
    await expect(listInboxChannelRoster(client, WORKSPACE_ID)).rejects.toMatchObject({
      status,
      code,
    });
    await expect(listInboxChannelRoster(client, WORKSPACE_ID)).rejects.toBeInstanceOf(ApiError);
  });

  it('passes an abort through as the fetch rejection', async () => {
    const controller = new AbortController();
    const fetchMock = jest.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      return Response.json(page);
    });
    const client = createApiClient('http://api.test', { fetch: fetchMock });
    controller.abort();
    await expect(
      listInboxChannelRoster(client, WORKSPACE_ID, {}, { signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});
