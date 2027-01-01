import { createApiClient, createScopedApiClient, type ApiClient } from '../src/client';

const BASE = 'https://example.test';
const WORKSPACE = '11111111-1111-4111-8111-111111111111';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function list(client: ApiClient) {
  return client.api.workspaces[':workspaceId'].orders.$get({
    param: { workspaceId: WORKSPACE },
    query: { limit: '25' },
  });
}

describe('scoped API client', () => {
  it('reuses the parent native credentials but retires a directory opening during async lookup', async () => {
    const cookie = deferred<string>();
    const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>();
    const getCookie = jest.fn(() => cookie.promise);
    const parent = createApiClient(BASE, {
      fetch: fetchMock,
      auth: { usesBrowserCookies: false, getCookie, captureRequestCurrent: () => () => true },
    });
    let generation = 1;
    const scoped = createScopedApiClient(parent, () => generation === 1)!;
    const request = list(scoped);
    expect(getCookie).toHaveBeenCalledTimes(1);
    generation = 2;
    cookie.resolve('session=TEST-ONLY');
    await expect(request).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(list(scoped)).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValue(Response.json({}));
    const next = createScopedApiClient(parent, () => generation === 2)!;
    expect((await list(next)).status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get('cookie')).toBe(
      'session=TEST-ONLY'
    );
  });

  it('preserves parent session retirement and browser credential settings', async () => {
    let rootCurrent = true;
    const fetchMock = jest
      .fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>()
      .mockResolvedValue(Response.json({}));
    const parent = createApiClient(BASE, {
      fetch: fetchMock,
      auth: { usesBrowserCookies: true, captureRequestCurrent: () => () => rootCurrent },
    });
    const scoped = createScopedApiClient(parent, () => true)!;
    rootCurrent = false;
    await expect(list(scoped)).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).not.toHaveBeenCalled();
    rootCurrent = true;
    expect((await list(scoped)).status).toBe(200);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      credentials: 'include',
      cache: 'no-store',
    });
  });

  it.each([200, 403])(
    'never delivers a late private response body after retirement (%s)',
    async (status) => {
      const response = deferred<Response>();
      const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
        () => response.promise
      );
      const parent = createApiClient(BASE, { fetch: fetchMock });
      let current = true;
      const scoped = createScopedApiClient(parent, () => current)!;
      const request = list(scoped);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      current = false;
      response.resolve(Response.json({ private: 'TEST-ONLY' }, { status }));
      if (status === 200) {
        await expect(request).rejects.toMatchObject({ name: 'AbortError' });
      } else {
        const refused = await request;
        expect(refused.status).toBe(403);
        expect(await refused.text()).toBe('');
      }
    }
  );

  it('does not invent a transport for a non-factory client', () => {
    expect(createScopedApiClient({} as ApiClient, () => true)).toBeNull();
  });
});
