import {
  ApiError,
  completeWhatsAppConnect,
  connectAttemptQueryKey,
  connectAttemptRefetchInterval,
  disconnectWhatsAppChannel,
  getConnectAttempt,
  startWhatsAppConnect,
} from '../src';

const workspaceId = '264442ff-4708-4ce5-84f6-999c19cc06d8';
const attemptId = '27c192dc-2546-4504-a680-8773a763bfd4';
const channelId = '5b3f6c1e-0a4e-4d3b-9f55-7a1f0c2d9e10';
const ticket = 'T'.repeat(43);
const TRUSTED_SETUP_ORIGIN = 'https://app.test';

type Call = [RequestInfo | URL, RequestInit | undefined];

/** A disposable transport; the tests never contact a remote endpoint. */
function setup(response: Response | Error) {
  const fetch = jest.fn<Promise<Response>, Call>(async () => {
    if (response instanceof Error) throw response;
    return response.clone();
  });
  return {
    fetch,
    options: { baseUrl: 'http://api.test/', fetch, trustedSetupOrigin: TRUSTED_SETUP_ORIGIN },
  };
}

describe('startWhatsAppConnect', () => {
  const result = {
    attemptId,
    setupUrl: `https://app.test/connect/whatsapp#ticket=${ticket}&workspaceId=${workspaceId}`,
    expiresAt: '2026-12-30T10:00:00.000Z',
  };

  it('posts the input to the workspace connect route without caching and returns the parsed result', async () => {
    const { fetch, options } = setup(Response.json(result, { status: 201 }));
    const signal = new AbortController().signal;
    await expect(
      startWhatsAppConnect(options, workspaceId, { returnTarget: 'native' }, { signal })
    ).resolves.toEqual(result);
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe(
      `http://api.test/api/workspaces/${workspaceId}/inbox/channels/whatsapp/connect`
    );
    expect(init).toMatchObject({ method: 'POST', cache: 'no-store', signal });
    expect(JSON.parse(String(init?.body))).toEqual({ returnTarget: 'native' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('sends the session cookie on native through the shared auth transport', async () => {
    const { fetch, options } = setup(Response.json(result, { status: 201 }));
    await startWhatsAppConnect(
      { ...options, auth: { usesBrowserCookies: false, getCookie: () => 'session=abc' } },
      workspaceId,
      { returnTarget: 'native' }
    );
    const headers = new Headers(fetch.mock.calls[0]![1]?.headers);
    expect(headers.get('Cookie')).toBe('session=abc');
  });

  it.each([
    [403, 'forbidden'],
    [404, 'channel_not_found'],
    [422, 'validation_failed'],
  ])('throws the server error for status %i', async (status, code) => {
    const { options } = setup(Response.json({ error: { code, message: 'x' } }, { status }));
    await expect(
      startWhatsAppConnect(options, workspaceId, { returnTarget: 'web' })
    ).rejects.toMatchObject({ status, code });
  });

  it('rejects an invalid workspace id before any request', async () => {
    const { fetch, options } = setup(Response.json(result, { status: 201 }));
    await expect(startWhatsAppConnect(options, 'nope', { returnTarget: 'web' })).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects a response outside the contract, such as a result with extra fields', async () => {
    const { options } = setup(Response.json({ ...result, token: 'secret' }, { status: 201 }));
    await expect(
      startWhatsAppConnect(options, workspaceId, { returnTarget: 'web' })
    ).rejects.toThrow();
  });
});

describe('completeWhatsAppConnect', () => {
  const input = { ticket, code: 'code-1', wabaId: '111', phoneNumberId: '222' };
  const result = {
    attemptId,
    status: 'completed',
    failureReason: null,
    returnUrl: `https://app.test/connect/return?attemptId=${attemptId}&workspaceId=${workspaceId}`,
  };

  it('uses the ticket as the only credential: no cookies, no referrer, no caching', async () => {
    const { fetch, options } = setup(Response.json(result));
    await expect(completeWhatsAppConnect(options, workspaceId, input)).resolves.toEqual(result);
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe(
      `http://api.test/api/workspaces/${workspaceId}/inbox/channels/whatsapp/complete`
    );
    expect(init).toMatchObject({
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    });
    expect(JSON.parse(String(init?.body))).toEqual(input);
    expect(new Headers(init?.headers).has('Cookie')).toBe(false);
    // Neither the ticket nor the code may appear in the address.
    expect(String(url)).not.toContain(ticket);
    expect(String(url)).not.toContain('code-1');
  });

  it('surfaces an invalid ticket as connect_attempt_invalid and does not retry', async () => {
    const { fetch, options } = setup(
      Response.json({ error: { code: 'connect_attempt_invalid', message: 'x' } }, { status: 409 })
    );
    const error = await completeWhatsAppConnect(options, workspaceId, input).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 409, code: 'connect_attempt_invalid' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      'a server error',
      Response.json({ error: { code: 'internal_error', message: 'x' } }, { status: 500 }),
    ],
    ['a network failure', new Error('network down')],
  ])('never retries after %s', async (_name, outcome) => {
    const { fetch, options } = setup(outcome);
    await expect(completeWhatsAppConnect(options, workspaceId, input)).rejects.toBeTruthy();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('reports a failed or unknown outcome as data, not as an error', async () => {
    const failed = { ...result, status: 'failed', failureReason: 'not_ready' };
    const { options } = setup(Response.json(failed));
    await expect(completeWhatsAppConnect(options, workspaceId, input)).resolves.toEqual(failed);
  });
});

describe('getConnectAttempt', () => {
  const status = {
    attemptId,
    channelType: 'whatsapp',
    status: 'open',
    failureReason: null,
    resultChannelId: null,
    expiresAt: '2026-12-30T10:00:00.000Z',
  };

  it('reads the attempt with the link workspace id and no caching', async () => {
    const { fetch, options } = setup(Response.json(status));
    await expect(getConnectAttempt(options, workspaceId, attemptId)).resolves.toEqual(status);
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe(
      `http://api.test/api/workspaces/${workspaceId}/inbox/channels/whatsapp/connect/${attemptId}`
    );
    expect(init).toMatchObject({ method: 'GET', cache: 'no-store' });
  });

  it('rejects an answer for a different attempt', async () => {
    const { options } = setup(Response.json({ ...status, attemptId: channelId }));
    await expect(getConnectAttempt(options, workspaceId, attemptId)).rejects.toThrow(
      'Unexpected connect attempt response.'
    );
  });

  it.each([
    [404, 'not_found'],
    [404, 'workspace_not_found'],
    [401, 'unauthorized'],
  ])('throws the neutral server error %i %s', async (httpStatus, code) => {
    const { options } = setup(
      Response.json({ error: { code, message: 'x' } }, { status: httpStatus })
    );
    await expect(getConnectAttempt(options, workspaceId, attemptId)).rejects.toMatchObject({
      status: httpStatus,
      code,
    });
  });

  it('rejects a malformed attempt id before any request', async () => {
    const { fetch, options } = setup(Response.json(status));
    await expect(getConnectAttempt(options, workspaceId, '../x')).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('disconnectWhatsAppChannel', () => {
  it('deletes the addressed channel and returns the disconnected result', async () => {
    const result = { channelId, status: 'disconnected' };
    const { fetch, options } = setup(Response.json(result));
    await expect(disconnectWhatsAppChannel(options, workspaceId, channelId)).resolves.toEqual(
      result
    );
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe(
      `http://api.test/api/workspaces/${workspaceId}/inbox/channels/whatsapp/${channelId}`
    );
    expect(init?.method).toBe('DELETE');
  });

  it('throws the server error for a channel that is not found', async () => {
    const { options } = setup(
      Response.json({ error: { code: 'channel_not_found', message: 'x' } }, { status: 404 })
    );
    await expect(disconnectWhatsAppChannel(options, workspaceId, channelId)).rejects.toMatchObject({
      status: 404,
      code: 'channel_not_found',
    });
  });
});

describe('connect attempt polling helpers', () => {
  it('keys the query by the link workspace and attempt', () => {
    expect(connectAttemptQueryKey(workspaceId, attemptId)).toEqual([
      'inbox',
      'connectAttempt',
      workspaceId,
      attemptId,
    ]);
  });

  it.each(['open', 'calling_provider', 'unknown', undefined] as const)(
    'polls every 5 seconds while the status is %s',
    (status) => {
      expect(connectAttemptRefetchInterval(status)).toBe(5000);
    }
  );

  it.each(['completed', 'failed', 'cancelled', 'expired'] as const)(
    'stops polling once the status is %s',
    (status) => {
      expect(connectAttemptRefetchInterval(status)).toBe(false);
    }
  );
});
