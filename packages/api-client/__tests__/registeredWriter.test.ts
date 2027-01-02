import type { RegisteredWriterCommand } from '@repo/contracts';

import {
  createRegisteredWriterClient,
  dispatchRegisteredWriter,
  type RegisteredWriterOpening,
} from '../src/registeredWriter';

const id = '123e4567-e89b-42d3-a456-426614174000';
const token = { operationId: id, fingerprint: 'a'.repeat(64) };
const command: RegisteredWriterCommand = {
  kind: 'stock_adjustment',
  variantId: id,
  input: { quantity: 1, reason: 'TEST' },
};
const ack = { ...token, kind: command.kind, workspaceId: id, memberId: id, ack: 'dispatched' };
const headers = { 'Cache-Control': 'private, no-store', 'Content-Type': 'application/json' };
function response(value: unknown = ack, status = 200, h: HeadersInit = headers) {
  return new Response(JSON.stringify(value), { status, headers: h });
}
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function harness(
  fetcher: typeof fetch = jest.fn(async () => response()),
  opts: {
    cookie?: () => string | Promise<string>;
    capture?: () => () => boolean;
    noAuth?: boolean;
  } = {}
) {
  let live = true;
  const client = createRegisteredWriterClient('https://registered.test', {
    fetch: fetcher,
    ...(opts.noAuth
      ? {}
      : {
          auth: {
            usesBrowserCookies: false,
            getCookie: opts.cookie ?? (() => 'synthetic=only'),
            captureRequestCurrent: opts.capture ?? (() => () => live),
          },
        }),
  });
  const opening: RegisteredWriterOpening = {
    client,
    workspaceId: id,
    memberId: id,
    userId: id,
    sessionId: 'session',
    token: { ...token },
    kind: command.kind,
  };
  return {
    client,
    opening,
    retire: () => {
      live = false;
    },
    run: (cmd = command, signal?: AbortSignal) =>
      dispatchRegisteredWriter(client, opening, (v) => live && v === opening, cmd, { signal }),
  };
}
describe('registered writer single-attempt SDK', () => {
  it('sends strict body once, requires no-store, returns acknowledgement only', async () => {
    const fetcher = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      expect(req.url).toEqual(
        'https://registered.test/api/workspaces/' + id + '/operation-recovery/dispatch'
      );
      expect(req.method).toEqual('POST');
      expect(req.headers.get('cookie')).toEqual('synthetic=only');
      expect(init?.cache).toBe('no-store');
      expect(await req.json()).toEqual({ ...command, ...token, expectedMemberId: id });
      return response();
    });
    expect(await harness(fetcher).run()).toEqual(ack);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it.each([
    response({ ...ack, fingerprint: 'b'.repeat(64) }),
    response({ ...ack, workspaceId: '00000000-0000-4000-8000-000000000000' }),
    response({ ...ack, status: 'committed' }),
    response(ack, 201),
    response(ack, 200, { 'Cache-Control': 'public' }),
    new Response('bad', { status: 200, headers }),
  ])('refuses mismatched/private response', async (result) => {
    await expect(harness(async () => result).run()).rejects.toThrow('did not match');
  });
  it('never forwards error body or replays a request', async () => {
    const fetcher = jest.fn(async () => response({ error: { message: 'PRIVATE' } }, 409));
    await expect(harness(fetcher).run()).rejects.toMatchObject({
      status: 409,
      message: expect.not.stringContaining('PRIVATE'),
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('rejects wrong kind, wrong opening and missing or throwing auth capture before fetch', async () => {
    const fetcher = jest.fn(async () => response());
    const h = harness(fetcher);
    await expect(
      h.run({
        kind: 'payment_record',
        orderId: id,
        input: { kind: 'payment', amountMinor: 1, method: 'upi' },
      })
    ).rejects.toThrow('did not match');
    Object.assign(h.opening, { workspaceId: id.toUpperCase() });
    await expect(h.run()).rejects.toThrow('did not match');
    await expect(harness(fetcher, { noAuth: true }).run()).rejects.toThrow('retired');
    await expect(
      harness(fetcher, {
        capture: () => {
          throw new Error('test');
        },
      }).run()
    ).rejects.toThrow('retired');
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('retired authority while native cookie held prevents dispatch', async () => {
    const cookie = deferred<string>();
    const started = deferred<void>();
    const fetcher = jest.fn(async () => response());
    const h = harness(fetcher, {
      cookie: () => {
        started.resolve(undefined);
        return cookie.promise;
      },
    });
    const pending = h.run();
    await started.promise;
    h.retire();
    cookie.resolve('synthetic=only');
    await expect(pending).rejects.toThrow('retired');
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('lost response stays uncertain and never repeats', async () => {
    const fetcher = jest.fn(async () => {
      throw new Error('TEST');
    });
    await expect(harness(fetcher).run()).rejects.toThrow('retain the token');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('old late refusal preserves only the HTTP status; success after retirement is refused', async () => {
    for (const status of [403, 200]) {
      const result = deferred<Response>();
      const started = deferred<void>();
      const h = harness(async () => {
        started.resolve(undefined);
        return result.promise;
      });
      const pending = h.run();
      await started.promise;
      h.retire();
      result.resolve(response(status === 200 ? ack : { error: { message: 'PRIVATE' } }, status));
      if (status === 403)
        await expect(pending).rejects.toMatchObject({ status: 403, message: 'Request failed' });
      else await expect(pending).rejects.toThrow('retired');
    }
  });
});
