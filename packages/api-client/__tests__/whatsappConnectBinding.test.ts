import {
  completeWhatsAppConnect,
  connectAttemptQueryKey,
  disconnectWhatsAppChannel,
  getConnectAttempt,
  pollConnectAttempt,
  startWhatsAppConnect,
} from '../src';

const workspaceId = '264442ff-4708-4ce5-84f6-999c19cc06d8';
const otherWorkspaceId = '9a1f3c52-7d0e-4c55-8e1a-2b6f6f0c1d11';
const attemptId = '27c192dc-2546-4504-a680-8773a763bfd4';
const otherAttemptId = '3f1c9d2a-1b7e-4a6f-9c3d-5e8a7b6c4d21';
const channelId = '5b3f6c1e-0a4e-4d3b-9f55-7a1f0c2d9e10';
const otherChannelId = 'c0ffee00-1b7e-4a6f-9c3d-5e8a7b6c4d21';
const ticket = 'T'.repeat(43);
const TRUSTED_SETUP_ORIGIN = 'https://app.test';

/** A disposable transport; the tests never contact a remote endpoint. */
function setup(body: unknown, status = 200) {
  const fetch = jest.fn(async () => Response.json(body, { status }));
  return {
    fetch,
    options: { baseUrl: 'http://api.test', fetch, trustedSetupOrigin: TRUSTED_SETUP_ORIGIN },
  };
}

const startResult = (setupUrl: string) => ({
  attemptId,
  setupUrl,
  expiresAt: '2026-12-30T10:00:00.000Z',
});
const goodSetupUrl = `https://app.test/connect/whatsapp#ticket=${ticket}&workspaceId=${workspaceId}`;

describe('start link binding', () => {
  it('accepts the setup page of the trusted origin that carries this workspace and a well-formed ticket', async () => {
    const { options } = setup(startResult(goodSetupUrl), 201);
    await expect(
      startWhatsAppConnect(options, workspaceId, { returnTarget: 'web' })
    ).resolves.toMatchObject({ attemptId });
  });

  it.each([
    [
      'another workspace',
      `https://app.test/connect/whatsapp#ticket=${ticket}&workspaceId=${otherWorkspaceId}`,
    ],
    ['no workspace', `https://app.test/connect/whatsapp#ticket=${ticket}`],
    ['a short ticket', `https://app.test/connect/whatsapp#ticket=abc&workspaceId=${workspaceId}`],
    [
      'plain http on a public host',
      `http://app.test/connect/whatsapp#ticket=${ticket}&workspaceId=${workspaceId}`,
    ],
    ['another path', `https://app.test/login#ticket=${ticket}&workspaceId=${workspaceId}`],
    [
      'a ticket in the query string',
      `https://app.test/connect/whatsapp?ticket=${ticket}#ticket=${ticket}&workspaceId=${workspaceId}`,
    ],
    [
      'embedded credentials',
      `https://user:pw@app.test/connect/whatsapp#ticket=${ticket}&workspaceId=${workspaceId}`,
    ],
    ['a non-URL', 'not a url'],
    [
      'an arbitrary HTTPS origin',
      `https://evil.test/connect/whatsapp#ticket=${ticket}&workspaceId=${workspaceId}`,
    ],
    [
      'a subdomain of the trusted origin',
      `https://sub.app.test/connect/whatsapp#ticket=${ticket}&workspaceId=${workspaceId}`,
    ],
    [
      'the trusted host on another port',
      `https://app.test:8443/connect/whatsapp#ticket=${ticket}&workspaceId=${workspaceId}`,
    ],
    [
      'a look-alike host that extends the trusted one',
      `https://app.test.evil.test/connect/whatsapp#ticket=${ticket}&workspaceId=${workspaceId}`,
    ],
    [
      'the trusted host with another scheme',
      `http://app.test/connect/whatsapp#ticket=${ticket}&workspaceId=${workspaceId}`,
    ],
  ])('rejects a setup link with %s', async (_name, setupUrl) => {
    const { options } = setup(startResult(setupUrl), 201);
    await expect(
      startWhatsAppConnect(options, workspaceId, { returnTarget: 'web' })
    ).rejects.toThrow('Unexpected connect response: setup link.');
  });
});

describe('trusted setup origin configuration', () => {
  it.each([
    ['https://app.test', 'https://app.test'],
    ['http://localhost:8081', 'http://localhost:8081'],
    ['http://127.0.0.1:8081', 'http://127.0.0.1:8081'],
  ])('accepts the exact configured origin %s', async (trusted, origin) => {
    const setupUrl = `${origin}/connect/whatsapp#ticket=${ticket}&workspaceId=${workspaceId}`;
    const options = {
      baseUrl: 'http://api.test',
      fetch: jest.fn(async () => Response.json(startResult(setupUrl), { status: 201 })),
      trustedSetupOrigin: trusted,
    };
    await expect(
      startWhatsAppConnect(options, workspaceId, { returnTarget: 'web' })
    ).resolves.toMatchObject({ attemptId });
  });

  it.each([
    ['empty', ''],
    ['not a URL', 'app.test'],
    ['a trailing slash', 'https://app.test/'],
    ['a path', 'https://app.test/connect'],
    ['embedded credentials', 'https://user:pw@app.test'],
    ['a public http origin', 'http://app.test'],
    ['another scheme', 'ftp://app.test'],
    ['a wildcard', 'https://*.app.test'],
  ])('rejects a trusted origin that is %s before any request', async (_name, trusted) => {
    const { fetch, options } = setup(startResult(goodSetupUrl), 201);
    await expect(
      startWhatsAppConnect({ ...options, trustedSetupOrigin: trusted }, workspaceId, {
        returnTarget: 'web',
      })
    ).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('return link binding', () => {
  const input = { ticket, code: 'code-1', wabaId: '111', phoneNumberId: '222' };
  const result = (returnUrl: string, id = attemptId) => ({
    attemptId: id,
    status: 'completed',
    failureReason: null,
    returnUrl,
  });

  it.each([
    `https://app.test/connect/return?attemptId=${attemptId}&workspaceId=${workspaceId}`,
    `sellerdesk://connect/return?attemptId=${attemptId}&workspaceId=${workspaceId}`,
  ])('accepts %s', async (returnUrl) => {
    const { options } = setup(result(returnUrl));
    await expect(completeWhatsAppConnect(options, workspaceId, input)).resolves.toMatchObject({
      attemptId,
    });
  });

  it.each([
    [
      'another attempt',
      `https://app.test/connect/return?attemptId=${otherAttemptId}&workspaceId=${workspaceId}`,
    ],
    [
      'another workspace',
      `https://app.test/connect/return?attemptId=${attemptId}&workspaceId=${otherWorkspaceId}`,
    ],
    [
      'another path',
      `https://app.test/elsewhere?attemptId=${attemptId}&workspaceId=${workspaceId}`,
    ],
    [
      'a javascript scheme',
      `javascript:alert(1)//?attemptId=${attemptId}&workspaceId=${workspaceId}`,
    ],
    [
      'plain http on a public host',
      `http://app.test/connect/return?attemptId=${attemptId}&workspaceId=${workspaceId}`,
    ],
    [
      'a fragment',
      `https://app.test/connect/return?attemptId=${attemptId}&workspaceId=${workspaceId}#x`,
    ],
    ['a missing attempt', `https://app.test/connect/return?workspaceId=${workspaceId}`],
  ])('rejects a return link with %s', async (_name, returnUrl) => {
    const { options } = setup(result(returnUrl));
    await expect(completeWhatsAppConnect(options, workspaceId, input)).rejects.toThrow(
      'Unexpected connect response: return link.'
    );
  });
});

describe('status and disconnect binding', () => {
  const status = (overrides: object = {}) => ({
    attemptId,
    channelType: 'whatsapp',
    status: 'open',
    failureReason: null,
    resultChannelId: null,
    expiresAt: '2026-12-30T10:00:00.000Z',
    ...overrides,
  });

  it('rejects an Instagram attempt read through the WhatsApp client', async () => {
    const { options } = setup(status({ channelType: 'instagram' }));
    await expect(getConnectAttempt(options, workspaceId, attemptId)).rejects.toThrow(
      'Unexpected connect attempt response.'
    );
  });

  it('rejects a disconnect result for another channel and accepts the addressed one', async () => {
    await expect(
      disconnectWhatsAppChannel(
        setup({ channelId: otherChannelId, status: 'disconnected' }).options,
        workspaceId,
        channelId
      )
    ).rejects.toThrow('Unexpected connect response: channel.');
    await expect(
      disconnectWhatsAppChannel(
        setup({ channelId: channelId.toUpperCase(), status: 'disconnected' }).options,
        workspaceId,
        channelId
      )
    ).resolves.toMatchObject({ status: 'disconnected' });
  });
});

describe('visit-scoped polling', () => {
  const status = (value: string) => ({
    attemptId,
    channelType: 'whatsapp',
    status: value,
    failureReason: null,
    resultChannelId: null,
    expiresAt: '2026-12-30T10:00:00.000Z',
  });

  it('adds the visit to the query key so another visit never shares the cache entry', () => {
    expect(connectAttemptQueryKey(workspaceId, attemptId, 'visit-1')).toEqual([
      'inbox',
      'connectAttempt',
      workspaceId,
      attemptId,
      'visit-1',
    ]);
    expect(connectAttemptQueryKey(workspaceId, attemptId, 'visit-1')).not.toEqual(
      connectAttemptQueryKey(workspaceId, attemptId, 'visit-2')
    );
  });

  it('polls until the status is final and then stops', async () => {
    const answers = [status('open'), status('calling_provider'), status('completed')];
    const fetch = jest.fn(async () => Response.json(answers.shift()));
    const seen: string[] = [];
    await expect(
      pollConnectAttempt({ baseUrl: 'http://api.test', fetch }, workspaceId, attemptId, {
        signal: new AbortController().signal,
        authSignal: new AbortController().signal,
        intervalMs: 1,
        onStatus: (value) => seen.push(value.status),
      })
    ).resolves.toBe('final');
    expect(seen).toEqual(['open', 'calling_provider', 'completed']);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('drops an answer that arrives after the visit ended and starts no further request', async () => {
    const controller = new AbortController();
    let release: () => void = () => undefined;
    const fetch = jest.fn(
      () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(Response.json(status('open')));
        })
    );
    const seen: string[] = [];
    const polling = pollConnectAttempt(
      { baseUrl: 'http://api.test', fetch },
      workspaceId,
      attemptId,
      {
        signal: controller.signal,
        authSignal: new AbortController().signal,
        intervalMs: 1,
        onStatus: (value) => seen.push(value.status),
      }
    );
    await Promise.resolve();
    controller.abort();
    release();
    await expect(polling).resolves.toBe('visit_ended');
    expect(seen).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('stops waiting between reads as soon as the visit ends', async () => {
    const controller = new AbortController();
    const fetch = jest.fn(async () => Response.json(status('open')));
    const polling = pollConnectAttempt(
      { baseUrl: 'http://api.test', fetch },
      workspaceId,
      attemptId,
      {
        signal: controller.signal,
        authSignal: new AbortController().signal,
        intervalMs: 60_000,
        onStatus: () => controller.abort(),
      }
    );
    await expect(polling).resolves.toBe('visit_ended');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('surfaces a real error while the visit is still live', async () => {
    const fetch = jest.fn(async () =>
      Response.json({ error: { code: 'not_found', message: 'x' } }, { status: 404 })
    );
    await expect(
      pollConnectAttempt({ baseUrl: 'http://api.test', fetch }, workspaceId, attemptId, {
        signal: new AbortController().signal,
        authSignal: new AbortController().signal,
        onStatus: () => undefined,
      })
    ).rejects.toMatchObject({ status: 404 });
  });
  it('starts no request when the session has already ended', async () => {
    const authController = new AbortController();
    authController.abort();
    const fetch = jest.fn(async () => Response.json(status('open')));
    await expect(
      pollConnectAttempt({ baseUrl: 'http://api.test', fetch }, workspaceId, attemptId, {
        signal: new AbortController().signal,
        authSignal: authController.signal,
        onStatus: () => undefined,
      })
    ).resolves.toBe('auth_lost');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('drops an answer that arrives after the session ended and reports the auth loss', async () => {
    const authController = new AbortController();
    let release: () => void = () => undefined;
    const fetch = jest.fn(
      () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(Response.json(status('completed')));
        })
    );
    const seen: string[] = [];
    const polling = pollConnectAttempt(
      { baseUrl: 'http://api.test', fetch },
      workspaceId,
      attemptId,
      {
        signal: new AbortController().signal,
        authSignal: authController.signal,
        intervalMs: 1,
        onStatus: (value) => seen.push(value.status),
      }
    );
    await Promise.resolve();
    authController.abort();
    release();
    await expect(polling).resolves.toBe('auth_lost');
    expect(seen).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('aborts the request in flight when the session ends', async () => {
    const authController = new AbortController();
    const fetch = jest.fn(
      (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('x', 'AbortError'))
          );
        })
    );
    const polling = pollConnectAttempt(
      { baseUrl: 'http://api.test', fetch },
      workspaceId,
      attemptId,
      {
        signal: new AbortController().signal,
        authSignal: authController.signal,
        onStatus: () => undefined,
      }
    );
    await Promise.resolve();
    authController.abort();
    await expect(polling).resolves.toBe('auth_lost');
  });

  it('stops waiting between reads as soon as the session ends', async () => {
    const authController = new AbortController();
    const fetch = jest.fn(async () => Response.json(status('open')));
    const polling = pollConnectAttempt(
      { baseUrl: 'http://api.test', fetch },
      workspaceId,
      attemptId,
      {
        signal: new AbortController().signal,
        authSignal: authController.signal,
        intervalMs: 60_000,
        onStatus: () => authController.abort(),
      }
    );
    await expect(polling).resolves.toBe('auth_lost');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('treats a 401 as lost authorization and does not read again', async () => {
    const fetch = jest.fn(async () =>
      Response.json({ error: { code: 'unauthorized', message: 'x' } }, { status: 401 })
    );
    const seen: string[] = [];
    await expect(
      pollConnectAttempt({ baseUrl: 'http://api.test', fetch }, workspaceId, attemptId, {
        signal: new AbortController().signal,
        authSignal: new AbortController().signal,
        intervalMs: 1,
        onStatus: (value) => seen.push(value.status),
      })
    ).resolves.toBe('auth_lost');
    expect(seen).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('removes its listeners from both signals when it finishes', async () => {
    const visit = new AbortController();
    const auth = new AbortController();
    const removed: string[] = [];
    for (const [name, controller] of [
      ['visit', visit],
      ['auth', auth],
    ] as const) {
      const original = controller.signal.removeEventListener.bind(controller.signal);
      controller.signal.removeEventListener = ((...args: Parameters<typeof original>) => {
        removed.push(name);
        return original(...args);
      }) as typeof original;
    }
    const fetch = jest.fn(async () => Response.json(status('completed')));
    await pollConnectAttempt({ baseUrl: 'http://api.test', fetch }, workspaceId, attemptId, {
      signal: visit.signal,
      authSignal: auth.signal,
      onStatus: () => undefined,
    });
    expect(removed.sort()).toEqual(['auth', 'visit']);
  });
});
