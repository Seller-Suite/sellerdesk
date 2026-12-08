import { createApiClient, createAuthenticatedFetch } from '../src';

type FetchArgs = [RequestInfo | URL, RequestInit?];

// Builds a fetch mock that returns the given status for every call.
function createFetchMock(status = 200) {
  return jest.fn<Promise<Response>, FetchArgs>(async () => new Response('{}', { status }));
}

describe('createAuthenticatedFetch', () => {
  it('asks the browser to send cookies on web and never reads the stored cookie', async () => {
    const baseFetch = createFetchMock();
    const getCookie = jest.fn(() => 'session=abc');
    const authenticatedFetch = createAuthenticatedFetch(
      { usesBrowserCookies: true, getCookie },
      baseFetch
    );

    await authenticatedFetch('http://api.test/x');

    expect(baseFetch.mock.calls[0]?.[1]?.credentials).toBe('include');
    expect(getCookie).not.toHaveBeenCalled();
  });

  it('attaches the stored session cookie on native and omits browser credentials', async () => {
    const baseFetch = createFetchMock();
    const authenticatedFetch = createAuthenticatedFetch(
      { usesBrowserCookies: false, getCookie: async () => 'session=abc' },
      baseFetch
    );

    await authenticatedFetch('http://api.test/x', { headers: { 'X-Test': '1' } });

    const init = baseFetch.mock.calls[0]?.[1];
    const headers = new Headers(init?.headers);
    expect(init?.credentials).toBe('omit');
    expect(headers.get('Cookie')).toBe('session=abc');
    expect(headers.get('X-Test')).toBe('1');
  });

  it('sends no Cookie header on native when signed out', async () => {
    const baseFetch = createFetchMock();
    const authenticatedFetch = createAuthenticatedFetch(
      { usesBrowserCookies: false, getCookie: async () => null },
      baseFetch
    );

    await authenticatedFetch('http://api.test/x');

    expect(new Headers(baseFetch.mock.calls[0]?.[1]?.headers).has('Cookie')).toBe(false);
  });

  it('re-checks the session after a 401 and returns the original response without replaying', async () => {
    const baseFetch = createFetchMock(401);
    const onUnauthorized = jest.fn(async () => undefined);
    const authenticatedFetch = createAuthenticatedFetch(
      { usesBrowserCookies: true, onUnauthorized },
      baseFetch
    );

    const response = await authenticatedFetch('http://api.test/x');

    expect(response.status).toBe(401);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(baseFetch).toHaveBeenCalledTimes(1);
  });

  it('shares one session re-check between concurrent 401 responses', async () => {
    const baseFetch = createFetchMock(401);
    let finishCheck: () => void = () => undefined;
    const onUnauthorized = jest.fn(() => new Promise<void>((resolve) => (finishCheck = resolve)));
    const authenticatedFetch = createAuthenticatedFetch(
      { usesBrowserCookies: true, onUnauthorized },
      baseFetch
    );

    const calls = Promise.all([
      authenticatedFetch('http://api.test/a'),
      authenticatedFetch('http://api.test/b'),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    finishCheck();
    await calls;

    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it('does not re-check the session for other statuses', async () => {
    const onUnauthorized = jest.fn();
    const authenticatedFetch = createAuthenticatedFetch(
      { usesBrowserCookies: true, onUnauthorized },
      createFetchMock(403)
    );

    await authenticatedFetch('http://api.test/x');

    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('still returns the response when the session re-check fails', async () => {
    const authenticatedFetch = createAuthenticatedFetch(
      {
        usesBrowserCookies: true,
        onUnauthorized: async () => {
          throw new Error('offline');
        },
      },
      createFetchMock(401)
    );

    await expect(authenticatedFetch('http://api.test/x')).resolves.toHaveProperty('status', 401);
  });
});

describe('createApiClient with auth options', () => {
  it('routes client requests through the authenticated transport', async () => {
    const baseFetch = createFetchMock();
    const client = createApiClient('http://api.test', {
      fetch: baseFetch,
      auth: { usesBrowserCookies: true },
    });

    await client.health.$get();

    expect(baseFetch.mock.calls[0]?.[1]?.credentials).toBe('include');
  });
});
