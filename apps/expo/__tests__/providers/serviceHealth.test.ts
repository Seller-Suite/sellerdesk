import { createServiceHealthProbe, resolveHealthUrl } from '@/providers/serviceHealth';

const base = 'https://api.example.test';
const url = base + '/health';
function response(
  body: unknown = { status: 'ok' },
  status = 200,
  responseUrl = url,
  redirected = false
) {
  const result = Response.json(body, { status });
  Object.defineProperties(result, {
    url: { value: responseUrl },
    redirected: { value: redirected },
  });
  return result;
}

describe('first-party service proof', () => {
  it.each([
    ['https://api.example.test/', url],
    ['https://api.example.test:8443', 'https://api.example.test:8443/health'],
    ['https://user:password@api.example.test', null],
    ['https://api.example.test/other', null],
    ['https://api.example.test?q=private', null],
    ['https://api.example.test#fragment', null],
    ['http://api.example.test', null],
    ['ftp://api.example.test', null],
    ['invalid', null],
  ])('resolves only an exact configured HTTPS origin: %s', (input, expected) => {
    expect(resolveHealthUrl(input)).toBe(expected);
  });

  it('allows only explicitly opted-in HTTP loopback', () => {
    expect(resolveHealthUrl('http://localhost:3001')).toBeNull();
    expect(resolveHealthUrl('http://localhost:3001', true)).toBe('http://localhost:3001/health');
    expect(resolveHealthUrl('http://127.0.0.1:3001', true)).toBe('http://127.0.0.1:3001/health');
    expect(resolveHealthUrl('http://[::1]:3001', true)).toBe('http://[::1]:3001/health');
    expect(resolveHealthUrl('http://localhost.example.test:3001', true)).toBeNull();
  });

  it('accepts only the strict actual GET /health contract with no credentials, cookie, body or redirect', async () => {
    const fetcher = jest.fn().mockResolvedValue(response());
    const probe = createServiceHealthProbe(base, { fetcher });
    const controller = new AbortController();
    expect(await probe(controller.signal)).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(url, {
      method: 'GET',
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      signal: expect.any(AbortSignal),
      headers: { accept: 'application/json' },
    });
  });

  it.each([
    response({ status: 'ok' }, 201),
    response({ status: 'failed' }),
    response({ status: 'ok', unexpected: true }),
    response(null),
    response({ status: 'ok' }, 200, 'https://other.example.test/health'),
    response({ status: 'ok' }, 200, url, true),
    new Response('not json', { status: 200 }),
  ])('fails closed on noncontract or redirected replies', async (reply) => {
    const fetcher = jest.fn().mockResolvedValue(reply);
    expect(await createServiceHealthProbe(base, { fetcher })(new AbortController().signal)).toBe(
      false
    );
  });

  it('does not send an invalid origin or a retired request, and a failure returns false', async () => {
    const fetcher = jest.fn().mockRejectedValue(new Error('offline'));
    const controller = new AbortController();
    expect(
      await createServiceHealthProbe('https://user:pass@api.example.test', { fetcher })(
        controller.signal
      )
    ).toBe(false);
    controller.abort();
    expect(await createServiceHealthProbe(base, { fetcher })(controller.signal)).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
    expect(await createServiceHealthProbe(base, { fetcher })(new AbortController().signal)).toBe(
      false
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('times out and aborts even a transport that ignores the signal', async () => {
    jest.useFakeTimers();
    try {
      const fetcher = jest.fn().mockReturnValue(new Promise<Response>(() => undefined));
      const result = createServiceHealthProbe(base, { fetcher })(new AbortController().signal);
      await jest.advanceTimersByTimeAsync(5_000);
      expect(await result).toBe(false);
      expect(fetcher.mock.calls[0]?.[1].signal.aborted).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('retires an in-flight ignored-abort response without accepting its late positive body', async () => {
    let resolve: (value: Response) => void = () => undefined;
    const fetcher = jest.fn().mockReturnValue(
      new Promise<Response>((yes) => {
        resolve = yes;
      })
    );
    const controller = new AbortController();
    const result = createServiceHealthProbe(base, { fetcher })(controller.signal);
    controller.abort();
    expect(await result).toBe(false);
    expect(fetcher.mock.calls[0]?.[1].signal.aborted).toBe(true);
    resolve(response());
  });
});
