import { ApiError, createApiClient, getWorkspaceWriteCapabilities } from '../src';

const workspaceId = '264442ff-4708-4ce5-84f6-999c19cc06d8';
const memberId = '27c192dc-2546-4504-a680-8773a763bfd4';
const result = {
  workspaceId,
  memberId,
  currency: 'INR',
  permissions: ['orders.create', 'products.write'],
  canCreateOrder: true,
  canCreateProduct: false,
  canAdjustStock: true,
};

/** In-process client with a disposable transport; never contacts a remote endpoint. */
function setup(response: Response) {
  const fetch = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(async () => response);
  return { fetch, client: createApiClient('http://api.test', { fetch }) };
}

describe('getWorkspaceWriteCapabilities', () => {
  it('reads only the addressed workspace with no-store, signal and no fabricated environment flags', async () => {
    const { client, fetch } = setup(Response.json(result));
    const signal = new AbortController().signal;
    await expect(getWorkspaceWriteCapabilities(client, workspaceId, { signal })).resolves.toEqual(
      result
    );
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe(`http://api.test/api/workspaces/${workspaceId}/write-capabilities`);
    expect(init?.method).toBe('GET');
    expect(init?.cache).toBe('no-store');
    expect(init?.signal).toBe(signal);
    expect(init?.body).toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('accepts all false without inferring true from reported permissions', async () => {
    const allOff = {
      ...result,
      canCreateOrder: false,
      canCreateProduct: false,
      canAdjustStock: false,
    };
    const { client } = setup(Response.json(allOff));
    await expect(getWorkspaceWriteCapabilities(client, workspaceId.toUpperCase())).resolves.toEqual(
      allOff
    );
  });

  it.each([401, 403, 404, 503, 500, 201])(
    'does not retry or return a fabricated signal for HTTP %i',
    async (status) => {
      const { client, fetch } = setup(
        Response.json(
          { error: { code: 'service_unavailable', message: 'TEST-ONLY refusal' } },
          { status }
        )
      );
      await expect(getWorkspaceWriteCapabilities(client, workspaceId)).rejects.toMatchObject({
        status,
      });
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  );

  it.each([
    { ...result, workspaceId: memberId },
    { ...result, currency: undefined },
    { ...result, currency: 'inr' },
    { ...result, currency: 'USD' },
    { ...result, currency: null },
    { ...result, memberId: 'invalid' },
    { ...result, permissions: ['orders.read'], canCreateOrder: true },
    { ...result, canCreateOrder: 'true' },
    { ...result, secret: 'TEST-ONLY' },
    { ...result, canAdjustStock: undefined },
  ])('rejects malformed, mismatched or overbroad success %#', async (body) => {
    const { client, fetch } = setup(Response.json(body));
    await expect(getWorkspaceWriteCapabilities(client, workspaceId)).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid workspace scope locally, before any network call', async () => {
    const { client, fetch } = setup(Response.json(result));
    await expect(getWorkspaceWriteCapabilities(client, 'wrong')).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('propagates transport cancellation, never retries', async () => {
    const { client, fetch } = setup(Response.json(result));
    const controller = new AbortController();
    controller.abort();
    const error = new Error('TEST-ONLY aborted');
    fetch.mockRejectedValueOnce(error);
    await expect(
      getWorkspaceWriteCapabilities(client, workspaceId, { signal: controller.signal })
    ).rejects.toBe(error);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]![1]?.signal).toBe(controller.signal);
  });

  it('uses the existing session transport and lets 401 recheck session without replaying the capability read', async () => {
    const fetch = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(async () =>
      Response.json({ error: { code: 'unauthorized', message: 'TEST-ONLY' } }, { status: 401 })
    );
    const recheck = jest.fn(async () => undefined);
    const client = createApiClient('http://api.test', {
      fetch,
      auth: {
        usesBrowserCookies: false,
        getCookie: () => 'session=TEST-ONLY',
        onUnauthorized: recheck,
      },
    });
    await expect(getWorkspaceWriteCapabilities(client, workspaceId)).rejects.toBeInstanceOf(
      ApiError
    );
    expect(new Headers(fetch.mock.calls[0]![1]?.headers).get('Cookie')).toBe('session=TEST-ONLY');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(recheck).toHaveBeenCalledTimes(1);
  });
});

it('returns actual unsupported monetary currency without fabricating monetary capability', async () => {
  const data = { ...result, currency: 'USD', canCreateOrder: false, canCreateProduct: false };
  const { client } = setup(Response.json(data));
  await expect(getWorkspaceWriteCapabilities(client, workspaceId)).resolves.toEqual(data);
});
