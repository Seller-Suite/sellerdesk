import { createApiClient, createAuthenticatedFetch, registerRequestDispatchGuard } from '../src';
import { SESSION_RECHECK_TIMEOUT_MS } from '../src/constants';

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

  it('keeps headers carried by a Request input on native and lets init headers win', async () => {
    const baseFetch = createFetchMock();
    const authenticatedFetch = createAuthenticatedFetch(
      { usesBrowserCookies: false, getCookie: async () => 'session=abc' },
      baseFetch
    );
    const request = new Request('http://api.test/x', {
      headers: { 'X-Request-Only': 'request', 'X-Shared': 'request' },
    });

    await authenticatedFetch(request, { headers: { 'X-Shared': 'init' } });

    const headers = new Headers(baseFetch.mock.calls[0]?.[1]?.headers);
    expect(headers.get('X-Request-Only')).toBe('request');
    expect(headers.get('X-Shared')).toBe('init');
    expect(headers.get('Cookie')).toBe('session=abc');
  });

  it('keeps the headers of a Request input when no init is given on native', async () => {
    const baseFetch = createFetchMock();
    const authenticatedFetch = createAuthenticatedFetch(
      { usesBrowserCookies: false, getCookie: async () => null },
      baseFetch
    );

    await authenticatedFetch(
      new Request('http://api.test/x', { headers: { 'X-Request-Only': 'request' } })
    );

    expect(new Headers(baseFetch.mock.calls[0]?.[1]?.headers).get('X-Request-Only')).toBe(
      'request'
    );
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

describe('createAuthenticatedFetch session re-check deadline', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('returns the 401 once a re-check resolves in time and leaves no timer behind', async () => {
    const baseFetch = createFetchMock(401);
    const onUnauthorized = jest.fn(
      () => new Promise<void>((resolve) => setTimeout(resolve, SESSION_RECHECK_TIMEOUT_MS / 5))
    );
    const authenticatedFetch = createAuthenticatedFetch(
      { usesBrowserCookies: true, onUnauthorized },
      baseFetch
    );

    const pending = authenticatedFetch('http://api.test/x');
    await jest.advanceTimersByTimeAsync(SESSION_RECHECK_TIMEOUT_MS / 5);
    const response = await pending;

    expect(response.status).toBe(401);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(baseFetch).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('returns the 401 without replaying when a re-check hangs past the deadline', async () => {
    const baseFetch = createFetchMock(401);
    const onUnauthorized = jest.fn(() => new Promise<void>(() => undefined));
    const authenticatedFetch = createAuthenticatedFetch(
      { usesBrowserCookies: true, onUnauthorized },
      baseFetch
    );

    const pending = authenticatedFetch('http://api.test/x');
    await jest.advanceTimersByTimeAsync(SESSION_RECHECK_TIMEOUT_MS);
    const response = await pending;

    expect(response.status).toBe(401);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(baseFetch).toHaveBeenCalledTimes(1);
  });

  it('does not settle before the deadline while a re-check is still hanging', async () => {
    const baseFetch = createFetchMock(401);
    const authenticatedFetch = createAuthenticatedFetch(
      { usesBrowserCookies: true, onUnauthorized: () => new Promise<void>(() => undefined) },
      baseFetch
    );
    let settled = false;

    const pending = authenticatedFetch('http://api.test/x').then(() => {
      settled = true;
    });
    await jest.advanceTimersByTimeAsync(SESSION_RECHECK_TIMEOUT_MS - 1);

    expect(settled).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    await pending;
    expect(settled).toBe(true);
  });

  it('returns the 401 without waiting when the re-check rejects and leaves no timer behind', async () => {
    const baseFetch = createFetchMock(401);
    const authenticatedFetch = createAuthenticatedFetch(
      {
        usesBrowserCookies: true,
        onUnauthorized: async () => {
          throw new Error('offline');
        },
      },
      baseFetch
    );

    const response = await authenticatedFetch('http://api.test/x');

    expect(response.status).toBe(401);
    expect(baseFetch).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('shares one timed-out re-check between concurrent 401 responses', async () => {
    const baseFetch = createFetchMock(401);
    const onUnauthorized = jest.fn(() => new Promise<void>(() => undefined));
    const authenticatedFetch = createAuthenticatedFetch(
      { usesBrowserCookies: true, onUnauthorized },
      baseFetch
    );

    const calls = Promise.all([
      authenticatedFetch('http://api.test/a'),
      authenticatedFetch('http://api.test/b'),
    ]);
    await jest.advanceTimersByTimeAsync(SESSION_RECHECK_TIMEOUT_MS);
    const responses = await calls;

    expect(responses.map((response) => response.status)).toEqual([401, 401]);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(baseFetch).toHaveBeenCalledTimes(2);
  });

  it('starts a fresh re-check for a later 401 once a hung re-check has timed out', async () => {
    const baseFetch = createFetchMock(401);
    const onUnauthorized = jest.fn(() => new Promise<void>(() => undefined));
    const authenticatedFetch = createAuthenticatedFetch(
      { usesBrowserCookies: true, onUnauthorized },
      baseFetch
    );

    const first = authenticatedFetch('http://api.test/a');
    await jest.advanceTimersByTimeAsync(SESSION_RECHECK_TIMEOUT_MS);
    await first;

    const second = authenticatedFetch('http://api.test/b');
    await jest.advanceTimersByTimeAsync(SESSION_RECHECK_TIMEOUT_MS);
    await second;

    expect(onUnauthorized).toHaveBeenCalledTimes(2);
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

describe('private authenticated transport boundary', () => {
  it.each([true, false])(
    'retires caller cookies and cache options (web=%s)',
    async (usesBrowserCookies) => {
      const baseFetch = createFetchMock();
      const getCookie = jest.fn(() => null);
      const authenticatedFetch = createAuthenticatedFetch(
        { usesBrowserCookies, getCookie },
        baseFetch
      );
      await authenticatedFetch(
        new Request('http://api.test/private', {
          headers: { Cookie: 'retired=secret', 'X-Keep': 'request' },
        }),
        { headers: { Cookie: 'another=retired', 'X-Init': 'init' }, cache: 'force-cache' }
      );
      const init = baseFetch.mock.calls[0]![1];
      expect(new Headers(init?.headers).has('Cookie')).toBe(false);
      expect(new Headers(init?.headers).get('X-Keep')).toBe('request');
      expect(new Headers(init?.headers).get('X-Init')).toBe('init');
      expect(init?.cache).toBe('no-store');
      expect(init?.credentials).toBe(usesBrowserCookies ? 'include' : 'omit');
      expect(getCookie).toHaveBeenCalledTimes(usesBrowserCookies ? 0 : 1);
    }
  );

  it('pre-aborted Request never reads credentials or dispatches', async () => {
    const controller = new AbortController();
    const baseFetch = createFetchMock();
    const getCookie = jest.fn(() => 'current=1');
    const authenticatedFetch = createAuthenticatedFetch(
      { usesBrowserCookies: false, getCookie },
      baseFetch
    );
    controller.abort();
    await expect(
      authenticatedFetch(new Request('http://api.test/private', { signal: controller.signal }))
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(getCookie).not.toHaveBeenCalled();
    expect(baseFetch).not.toHaveBeenCalled();
  });

  it('keeps an explicit null or active signal override distinct from an inherited aborted Request signal', async () => {
    const retired = new AbortController();
    const active = new AbortController();
    retired.abort();
    const request = new Request('http://api.test/private', { signal: retired.signal });
    const baseFetch = createFetchMock();
    const getCookie = jest.fn(() => 'session=current');
    const authenticatedFetch = createAuthenticatedFetch(
      { usesBrowserCookies: false, getCookie },
      baseFetch
    );

    await expect(authenticatedFetch(request, { signal: undefined })).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(getCookie).not.toHaveBeenCalled();
    expect(baseFetch).not.toHaveBeenCalled();

    await authenticatedFetch(request, { signal: null });
    expect(baseFetch).toHaveBeenCalledTimes(1);
    expect(baseFetch.mock.calls[0]?.[1]?.signal).toBeNull();

    await authenticatedFetch(request, { signal: active.signal });
    expect(baseFetch).toHaveBeenCalledTimes(2);
    expect(baseFetch.mock.calls[1]?.[1]?.signal).toBe(active.signal);
    expect(getCookie).toHaveBeenCalledTimes(2);
  });

  it('retires a pending native cookie lookup promptly without dispatching its late result', async () => {
    const controller = new AbortController();
    const baseFetch = createFetchMock();
    let finish!: (cookie: string) => void;
    const getCookie = jest.fn(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        })
    );
    const authenticatedFetch = createAuthenticatedFetch(
      { usesBrowserCookies: false, getCookie },
      baseFetch
    );
    const pending = authenticatedFetch('http://api.test/private', { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    finish('retired=secret');
    await Promise.resolve();
    expect(baseFetch).not.toHaveBeenCalled();
  });

  it.each([401, 403, 404])(
    'preserves a real late refusal %s without starting a retired session recheck',
    async (status) => {
      const controller = new AbortController();
      let finish!: (response: Response) => void;
      const baseFetch = jest.fn<Promise<Response>, FetchArgs>(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          })
      );
      const onUnauthorized = jest.fn();
      const authenticatedFetch = createAuthenticatedFetch(
        { usesBrowserCookies: true, onUnauthorized },
        baseFetch
      );
      const pending = authenticatedFetch('http://api.test/private', { signal: controller.signal });
      expect(baseFetch).toHaveBeenCalledTimes(1);
      controller.abort();
      finish(
        new Response('TEST-ONLY retired private body', {
          status,
          headers: { 'X-Private': 'TEST-ONLY' },
        })
      );
      const refusal = await pending;
      expect(refusal.status).toBe(status);
      expect(await refusal.text()).toBe('');
      expect(refusal.headers.has('X-Private')).toBe(false);
      expect(onUnauthorized).not.toHaveBeenCalled();
      expect(baseFetch).toHaveBeenCalledTimes(1);
    }
  );

  it('suppresses a successful private response from an abort-ignoring transport', async () => {
    const controller = new AbortController();
    let finish!: (response: Response) => void;
    const baseFetch = jest.fn<Promise<Response>, FetchArgs>(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const authenticatedFetch = createAuthenticatedFetch({ usesBrowserCookies: true }, baseFetch);
    const pending = authenticatedFetch('http://api.test/private', { signal: controller.signal });
    controller.abort();
    finish(Response.json({ private: 'TEST-ONLY' }));
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('does not surface an unrelated late transport failure after cancellation', async () => {
    const controller = new AbortController();
    let fail!: (error: Error) => void;
    const baseFetch = jest.fn<Promise<Response>, FetchArgs>(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        })
    );
    const authenticatedFetch = createAuthenticatedFetch({ usesBrowserCookies: true }, baseFetch);
    const pending = authenticatedFetch('http://api.test/private', { signal: controller.signal });
    controller.abort();
    fail(new Error('TEST-ONLY late private failure'));
    await expect(pending).rejects.toMatchObject({ name: 'AbortError', message: 'Request aborted' });
  });

  it('cancels one caller waiting on a shared 401 recheck without replaying either', async () => {
    const controller = new AbortController();
    const baseFetch = jest.fn<Promise<Response>, FetchArgs>(
      async () =>
        new Response('TEST-ONLY active refusal details', {
          status: 401,
          headers: { 'X-Safe-Active': '1' },
        })
    );
    let finish!: () => void;
    let started!: () => void;
    const checking = new Promise<void>((resolve) => {
      started = resolve;
    });
    const onUnauthorized = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
          started();
        })
    );
    const authenticatedFetch = createAuthenticatedFetch(
      { usesBrowserCookies: true, onUnauthorized },
      baseFetch
    );
    const first = authenticatedFetch('http://api.test/a', { signal: controller.signal });
    const second = authenticatedFetch('http://api.test/b');
    await checking;
    controller.abort();
    const retired = await first;
    expect(retired.status).toBe(401);
    expect(await retired.text()).toBe('');
    expect(retired.headers.has('X-Safe-Active')).toBe(false);
    finish();
    const active = await second;
    expect(active.status).toBe(401);
    expect(await active.text()).toBe('TEST-ONLY active refusal details');
    expect(active.headers.get('X-Safe-Active')).toBe('1');
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(baseFetch).toHaveBeenCalledTimes(2);
  });
});

describe('captured root request authority', () => {
  it('captures the original registration before dispatch and never refreshes a successor on late 401', async () => {
    let epoch = 1;
    let release!: (response: Response) => void;
    const oldRefresh = jest.fn();
    const newRefresh = jest.fn();
    const transport = jest
      .fn<Promise<Response>, FetchArgs>()
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            release = resolve;
          })
      )
      .mockResolvedValueOnce(new Response('current refusal', { status: 401 }));
    const authenticated = createAuthenticatedFetch(
      {
        usesBrowserCookies: true,
        captureRequestCurrent: () => {
          const expected = epoch;
          return () => epoch === expected;
        },
        captureUnauthorized: () => (epoch === 1 ? oldRefresh : newRefresh),
      },
      transport
    );
    const old = authenticated('https://api.test/old');
    epoch = 2;
    release(new Response('private old refusal body', { status: 401 }));
    const retired = await old;
    expect(retired.status).toBe(401);
    expect(await retired.text()).toBe('');
    expect(oldRefresh).not.toHaveBeenCalled();
    expect(newRefresh).not.toHaveBeenCalled();
    const current = await authenticated('https://api.test/new');
    expect(await current.text()).toBe('current refusal');
    expect(newRefresh).toHaveBeenCalledTimes(1);
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it('does not fall back to the global legacy callback when capture has no current registration', async () => {
    const legacy = jest.fn();
    const authenticated = createAuthenticatedFetch(
      {
        usesBrowserCookies: true,
        onUnauthorized: legacy,
        captureUnauthorized: () => undefined,
      },
      createFetchMock(401)
    );
    expect((await authenticated('https://api.test/x')).status).toBe(401);
    expect(legacy).not.toHaveBeenCalled();
  });

  it('coalesces the same captured current registration and leaves independent registrations independent', async () => {
    let complete!: () => void;
    let callback: () => Promise<unknown> | unknown = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          complete = resolve;
        })
    );
    const first = callback;
    const replacement = jest.fn();
    const transport = createFetchMock(401);
    const authenticated = createAuthenticatedFetch(
      {
        usesBrowserCookies: true,
        captureUnauthorized: () => callback,
      },
      transport
    );
    const a = authenticated('https://api.test/a');
    const b = authenticated('https://api.test/b');
    await Promise.resolve();
    await Promise.resolve();
    expect(first).toHaveBeenCalledTimes(1);
    callback = replacement;
    expect((await authenticated('https://api.test/c')).status).toBe(401);
    expect(replacement).toHaveBeenCalledTimes(1);
    complete();
    expect((await a).status).toBe(401);
    expect((await b).status).toBe(401);
    expect(transport).toHaveBeenCalledTimes(3);
  });

  it('retires a credential lookup across same-actor ABA before any transport', async () => {
    let generation = 1;
    let release!: (cookie: string) => void;
    const transport = createFetchMock();
    const auth = createAuthenticatedFetch(
      {
        usesBrowserCookies: false,
        getCookie: () =>
          new Promise<string>((resolve) => {
            release = resolve;
          }),
        captureRequestCurrent: () => {
          const current = generation;
          return () => current === generation;
        },
      },
      transport
    );
    const request = auth('https://api.test/retired');
    generation += 2; // A→B→A uses a different original opening even when account fields agree.
    release('synthetic-cookie');
    await expect(request).rejects.toMatchObject({ name: 'AbortError' });
    expect(transport).not.toHaveBeenCalled();
  });

  it.each([200, 403, 404])(
    'conceals a late retired status %i without losing real refusal status',
    async (status) => {
      let current = true;
      let release!: (response: Response) => void;
      const auth = createAuthenticatedFetch(
        {
          usesBrowserCookies: true,
          captureRequestCurrent: () => () => current,
        },
        () =>
          new Promise<Response>((resolve) => {
            release = resolve;
          })
      );
      const request = auth('https://api.test/retired');
      current = false;
      release(new Response('private', { status }));
      if (status === 200) await expect(request).rejects.toMatchObject({ name: 'AbortError' });
      else {
        const response = await request;
        expect(response.status).toBe(status);
        expect(await response.text()).toBe('');
      }
    }
  );

  it('refuses an initially retired opening before reading cookie or doing network operations', async () => {
    const getCookie = jest.fn();
    const transport = createFetchMock();
    const request = createAuthenticatedFetch(
      {
        usesBrowserCookies: false,
        getCookie,
        captureRequestCurrent: () => () => false,
      },
      transport
    );
    await expect(request('https://api.test/x')).rejects.toMatchObject({ name: 'AbortError' });
    expect(getCookie).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });
});

describe('per-request dispatch guard', () => {
  it('refuses a stale native command before credentials are read', async () => {
    const baseFetch = createFetchMock();
    const getCookie = jest.fn(() => 'session=synthetic');
    const controller = new AbortController();
    const release = registerRequestDispatchGuard(controller.signal, () => false);
    try {
      const request = createAuthenticatedFetch({ usesBrowserCookies: false, getCookie }, baseFetch);
      await expect(
        request('http://api.test/command', { signal: controller.signal })
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(getCookie).not.toHaveBeenCalled();
      expect(baseFetch).not.toHaveBeenCalled();
    } finally {
      release();
    }
  });

  it('captures one exact native generation before a deferred cookie and checks it again before dispatch', async () => {
    let current = true;
    let resolveCookie!: (value: string) => void;
    const getCookie = jest.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveCookie = resolve;
        })
    );
    const baseFetch = createFetchMock();
    const client = createApiClient('http://api.test', {
      fetch: baseFetch,
      auth: { usesBrowserCookies: false, getCookie },
    });
    const controller = new AbortController();
    const release = registerRequestDispatchGuard(controller.signal, () => current);
    try {
      const pending = client.health.$get(undefined, { init: { signal: controller.signal } });
      expect(getCookie).toHaveBeenCalledTimes(1);
      current = false;
      resolveCookie('session=synthetic');
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      expect(baseFetch).not.toHaveBeenCalled();
    } finally {
      release();
    }
  });

  it('does not falsely cancel a dispatched successful response after the command generation changes', async () => {
    let current = true;
    let resolveResponse!: (value: Response) => void;
    const baseFetch = jest.fn<Promise<Response>, FetchArgs>(
      () =>
        new Promise<Response>((resolve) => {
          resolveResponse = resolve;
        })
    );
    const controller = new AbortController();
    const release = registerRequestDispatchGuard(controller.signal, () => current);
    try {
      const request = createAuthenticatedFetch({ usesBrowserCookies: true }, baseFetch);
      const pending = request('http://api.test/command', { signal: controller.signal });
      expect(baseFetch).toHaveBeenCalledTimes(1);
      current = false;
      resolveResponse(new Response('{}', { status: 200 }));
      await expect(pending).resolves.toHaveProperty('status', 200);
    } finally {
      release();
    }
  });
});
