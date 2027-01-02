import type { OperationRecoveryResponse } from '@repo/contracts';

import type { ApiAuthOptions } from '../src/authenticatedFetch';
import {
  createOperationRecoveryClient,
  fenceOperationRecovery,
  OperationRecoveryOpeningRetiredError,
  OperationRecoveryResponseMismatchError,
  OperationRecoveryTransportError,
  prepareOperationRecovery,
  readOperationRecoveryStatus,
  type OperationRecoveryOpening,
} from '../src/operationRecovery';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const scope = {
  workspaceId: uuid(1),
  memberId: uuid(2),
  userId: uuid(3),
  sessionId: 'TEST-ONLY session',
};
const token = { operationId: uuid(4), fingerprint: 'a'.repeat(64) };
const known = {
  ...token,
  workspaceId: scope.workspaceId,
  memberId: scope.memberId,
  kind: 'product_create',
  status: 'pending',
} as const satisfies OperationRecoveryResponse;
const unknown = { ...token, status: 'unknown' } as const satisfies OperationRecoveryResponse;
const privateHeaders = { 'cache-control': 'private, no-store' };

/** Uses actual Hono transport, exact synthetic opening, and controlled in-process fetch only. */
function setup(fetchMock: typeof fetch, auth?: ApiAuthOptions) {
  const client = createOperationRecoveryClient('https://api.example.test', {
    fetch: fetchMock,
    auth,
  });
  const opening: OperationRecoveryOpening = Object.freeze({
    client,
    ...scope,
    token: Object.freeze({ ...token }),
    kind: 'product_create',
  });
  return { client, opening };
}
function response(body: unknown = known, status = 200, headers: HeadersInit = privateHeaders) {
  return Response.json(body, { status, headers });
}
function held<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe('staged exact operation recovery client', () => {
  it('uses body-only no-store prepare/status/fence routes, and never sends local user or session ids', async () => {
    const fetchMock = jest.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => response());
    const h = setup(fetchMock);
    expect(await prepareOperationRecovery(h.client, h.opening, () => true)).toEqual(known);
    expect(await readOperationRecoveryStatus(h.client, h.opening, () => true)).toEqual(known);
    expect(await fenceOperationRecovery(h.client, h.opening, () => true)).toEqual(known);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    for (const [i, operation] of ['prepare', 'status', 'fence'].entries()) {
      const [input, init] = fetchMock.mock.calls[i]!;
      expect(String(input)).toBe(
        `https://api.example.test/api/workspaces/${scope.workspaceId}/operation-recovery/${operation}`
      );
      expect(init).toMatchObject({ method: 'POST', cache: 'no-store' });
      expect(new Headers(init?.headers).get('content-type')).toBe('application/json');
      expect(JSON.parse(String(init?.body))).toEqual({
        ...token,
        expectedMemberId: scope.memberId,
        ...(operation === 'prepare' ? { kind: 'product_create' } : {}),
      });
    }
  });

  it.each(['committed', 'definitive_not_committed', 'pending'] as const)(
    'returns exact server-attested %s only, including a restored token without local kind',
    async (status) => {
      const result = { ...known, status };
      const h = setup(async () => response(result));
      const restored: OperationRecoveryOpening = { ...h.opening, kind: undefined };
      expect(await readOperationRecoveryStatus(h.client, restored, () => true)).toEqual(result);
    }
  );

  it('returns a strict unknown as unknown, never a fabricated known or terminal state', async () => {
    const h = setup(async () => response(unknown));
    expect(await prepareOperationRecovery(h.client, h.opening, () => true)).toEqual(unknown);
    expect(await readOperationRecoveryStatus(h.client, h.opening, () => true)).toEqual(unknown);
    expect(await fenceOperationRecovery(h.client, h.opening, () => true)).toEqual(unknown);
  });

  it.each([
    { ...known, operationId: uuid(9) },
    { ...known, fingerprint: 'b'.repeat(64) },
    { ...known, workspaceId: uuid(9) },
    { ...known, memberId: uuid(9) },
    { ...known, kind: 'payment_record' },
    { ...known, status: 'definitive' },
    { ...known, customerId: uuid(9) },
    { ...unknown, memberId: scope.memberId },
    { ...unknown, kind: 'product_create' },
    { ...unknown, fingerprint: 'b'.repeat(64) },
  ])('rejects a foreign or untrusted success body without retry', async (body) => {
    const fetchMock = jest.fn(async () => response(body));
    const h = setup(fetchMock);
    await expect(
      readOperationRecoveryStatus(h.client, h.opening, () => true)
    ).rejects.toBeInstanceOf(OperationRecoveryResponseMismatchError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    { status: 201, headers: privateHeaders },
    { status: 200, headers: {} },
    { status: 200, headers: { 'cache-control': 'private' } },
    { status: 200, headers: { 'cache-control': 'no-store' } },
  ])(
    'rejects unexpected successful HTTP status or missing private no-store assertion',
    async ({ status, headers }) => {
      const answer = response(known, status, headers);
      const decode = jest.spyOn(answer, 'json');
      const h = setup(async () => answer);
      await expect(
        readOperationRecoveryStatus(h.client, h.opening, () => true)
      ).rejects.toBeInstanceOf(OperationRecoveryResponseMismatchError);
      expect(decode).not.toHaveBeenCalled();
    }
  );

  it('does not send invalid openings, unapproved kind, malformed token, missing prepare kind or aborted signals', async () => {
    const fetchMock = jest.fn();
    const getCookie = jest.fn();
    const h = setup(fetchMock, { usesBrowserCookies: false, getCookie });
    for (const invalid of [
      { ...h.opening, workspaceId: 'not-a-uuid' },
      { ...h.opening, memberId: 'not-a-uuid' },
      { ...h.opening, userId: 'not-a-uuid' },
      { ...h.opening, workspaceId: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA' },
    ]) {
      await expect(
        readOperationRecoveryStatus(h.client, invalid, () => true)
      ).rejects.toBeInstanceOf(OperationRecoveryResponseMismatchError);
    }
    await expect(
      prepareOperationRecovery(h.client, { ...h.opening, kind: undefined }, () => true)
    ).rejects.toThrow();
    await expect(
      prepareOperationRecovery(
        h.client,
        { ...h.opening, token: { ...token, fingerprint: 'invalid' } },
        () => true
      )
    ).rejects.toThrow();
    await expect(
      prepareOperationRecovery(h.client, { ...h.opening, kind: 'unapproved' as never }, () => true)
    ).rejects.toThrow();
    for (const retired of [
      { ...h.opening, sessionId: ' ' },
      { ...h.opening, client: setup(fetchMock).client },
    ]) {
      await expect(
        readOperationRecoveryStatus(h.client, retired, () => true)
      ).rejects.toBeInstanceOf(OperationRecoveryOpeningRetiredError);
    }
    await expect(
      readOperationRecoveryStatus(h.client, h.opening, () => false)
    ).rejects.toBeInstanceOf(OperationRecoveryOpeningRetiredError);
    await expect(
      readOperationRecoveryStatus(h.client, h.opening, () => {
        throw new Error('PRIVATE');
      })
    ).rejects.toBeInstanceOf(OperationRecoveryOpeningRetiredError);
    const controller = new AbortController();
    controller.abort();
    await expect(
      readOperationRecoveryStatus(h.client, h.opening, () => true, { signal: controller.signal })
    ).rejects.toBeInstanceOf(OperationRecoveryOpeningRetiredError);
    expect(getCookie).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a noncurrent or broken root capture before native credentials', async () => {
    for (const captureRequestCurrent of [
      () => () => false,
      () => {
        throw new Error('PRIVATE');
      },
    ]) {
      const getCookie = jest.fn();
      const fetchMock = jest.fn();
      const h = setup(fetchMock, { usesBrowserCookies: false, getCookie, captureRequestCurrent });
      await expect(
        readOperationRecoveryStatus(h.client, h.opening, () => true)
      ).rejects.toBeInstanceOf(OperationRecoveryOpeningRetiredError);
      expect(getCookie).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    }
  });

  it.each(['workspaceId', 'memberId', 'userId', 'sessionId', 'token', 'kind', 'client'] as const)(
    'checks captured %s immediately before dispatch after credential wait',
    async (field) => {
      const credentials = held<string>();
      const reached = held<void>();
      const fetchMock = jest.fn();
      const h = setup(fetchMock, {
        usesBrowserCookies: false,
        getCookie: () => {
          reached.resolve();
          return credentials.promise;
        },
      });
      const opening = { ...h.opening, token: { ...token } };
      const call = prepareOperationRecovery(h.client, opening, () => true);
      await reached.promise;
      if (field === 'token') opening.token.fingerprint = 'b'.repeat(64);
      else if (field === 'kind') opening.kind = 'stock_adjustment';
      else if (field === 'client') opening.client = setup(fetchMock).client;
      else opening[field] = uuid(9);
      credentials.resolve('session=TEST');
      await expect(call).rejects.toBeInstanceOf(OperationRecoveryOpeningRetiredError);
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  it('uses captured root authority through credential wait even when caller has not retired rendering', async () => {
    let root = true;
    const cookie = held<string>();
    const reached = held<void>();
    const fetchMock = jest.fn();
    const captureRequestCurrent = jest.fn(() => () => root);
    const h = setup(fetchMock, {
      usesBrowserCookies: false,
      captureRequestCurrent,
      getCookie: () => {
        reached.resolve();
        return cookie.promise;
      },
    });
    const pending = readOperationRecoveryStatus(h.client, h.opening, () => true);
    await reached.promise;
    root = false;
    cookie.resolve('session=TEST');
    await expect(pending).rejects.toBeInstanceOf(OperationRecoveryOpeningRetiredError);
    expect(captureRequestCurrent).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([200, 401, 403, 404, 500])(
    'withholds retired response body for HTTP %i, preserves only real access refusal',
    async (status) => {
      let current = true;
      const answer = response(
        { error: { code: 'forbidden', message: 'PRIVATE', fields: { token } } },
        status
      );
      const decode = jest.spyOn(answer, 'json');
      const onUnauthorized = jest.fn();
      const captureUnauthorized = jest.fn(() => onUnauthorized);
      const h = setup(
        async () => {
          current = false;
          return answer;
        },
        { usesBrowserCookies: true, captureUnauthorized }
      );
      const pending = readOperationRecoveryStatus(h.client, h.opening, () => current);
      if ([401, 403, 404].includes(status)) {
        await expect(pending).rejects.toMatchObject({
          status,
          code: 'unknown_error',
          message: 'Request failed',
        });
      } else {
        await expect(pending).rejects.toBeInstanceOf(OperationRecoveryOpeningRetiredError);
      }
      expect(decode).not.toHaveBeenCalled();
      expect(onUnauthorized).not.toHaveBeenCalled();
    }
  );

  it('withholds decoded terminal success if root retires during JSON parsing even with current caller', async () => {
    let root = true;
    const body = held<unknown>();
    const reached = held<void>();
    const answer = response();
    answer.json = jest.fn(() => {
      reached.resolve();
      return body.promise;
    });
    const h = setup(async () => answer, {
      usesBrowserCookies: true,
      captureRequestCurrent: () => () => root,
    });
    const pending = fenceOperationRecovery(h.client, h.opening, () => true);
    await reached.promise;
    root = false;
    body.resolve({ ...known, status: 'committed' });
    await expect(pending).rejects.toBeInstanceOf(OperationRecoveryOpeningRetiredError);
  });

  it.each([200, 403, 409])(
    'retains no body information when opening retires during error/JSON decoding (%i)',
    async (status) => {
      let current = true;
      const body = held<unknown>();
      const reached = held<void>();
      const answer = response(known, status);
      answer.json = jest.fn(() => {
        reached.resolve();
        return body.promise;
      });
      const h = setup(async () => answer);
      const pending = readOperationRecoveryStatus(h.client, h.opening, () => current);
      await reached.promise;
      current = false;
      body.reject(new Error('PRIVATE'));
      if (status === 403) {
        await expect(pending).rejects.toMatchObject({
          status,
          code: 'unknown_error',
          message: 'Request failed',
        });
      } else {
        await expect(pending).rejects.toBeInstanceOf(OperationRecoveryOpeningRetiredError);
      }
    }
  );

  it('captures one current unauthorized recheck, attaches current native cookie, and sanitizes server error data', async () => {
    const recheck = jest.fn();
    const fallback = jest.fn();
    const mockedFetch = jest.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      response({ error: { code: 'unauthorized', message: 'PRIVATE', fields: { token } } }, 401)
    );
    const h = setup(mockedFetch, {
      usesBrowserCookies: false,
      getCookie: async () => 'session=TEST',
      onUnauthorized: fallback,
      captureUnauthorized: () => recheck,
    });
    await expect(
      readOperationRecoveryStatus(h.client, h.opening, () => true)
    ).rejects.toMatchObject({
      status: 401,
      code: 'unauthorized',
      message: 'Operation recovery request failed.',
      fields: undefined,
    });
    expect(recheck).toHaveBeenCalledTimes(1);
    expect(fallback).not.toHaveBeenCalled();
    expect(mockedFetch).toHaveBeenCalledTimes(1);
    expect(new Headers(mockedFetch.mock.calls[0]![1]?.headers).get('cookie')).toBe('session=TEST');
  });

  it('sanitizes unexpected error codes and network or malformed current response', async () => {
    const h = setup(async () =>
      response({ error: { code: 'PRIVATE_CODE', message: 'PRIVATE' } }, 409)
    );
    await expect(fenceOperationRecovery(h.client, h.opening, () => true)).rejects.toMatchObject({
      status: 409,
      code: 'unknown_error',
      message: 'Operation recovery request failed.',
    });
    const malformed = setup(async () => new Response('broken', { headers: privateHeaders }));
    await expect(
      readOperationRecoveryStatus(malformed.client, malformed.opening, () => true)
    ).rejects.toBeInstanceOf(OperationRecoveryResponseMismatchError);
    const network = setup(async () => {
      throw new Error('PRIVATE');
    });
    await expect(
      readOperationRecoveryStatus(network.client, network.opening, () => true)
    ).rejects.toBeInstanceOf(OperationRecoveryTransportError);
    const abortedError = new Error('PRIVATE');
    abortedError.name = 'AbortError';
    const errorResponse = response({}, 409);
    errorResponse.json = jest.fn(async () => {
      throw abortedError;
    });
    const aborted = setup(async () => errorResponse);
    await expect(
      readOperationRecoveryStatus(aborted.client, aborted.opening, () => true)
    ).rejects.toMatchObject({ status: 409, code: 'unknown_error' });
  });
});
