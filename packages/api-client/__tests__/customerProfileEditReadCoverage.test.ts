import {
  createCustomerProfileEditClient,
  CustomerProfileEditRetiredError,
  readCustomerProfileOpening,
  saveCustomerProfileEdit,
  type CustomerProfileEditAttempt,
} from '../src/customerProfileEdit';

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const CUSTOMER = '22222222-2222-4222-8222-222222222222';
const MEMBER = '33333333-3333-4333-8333-333333333333';
const USER = '44444444-4444-4444-8444-444444444444';
const OTHER = '55555555-5555-4555-8555-555555555555';
const snapshot = {
  workspaceId: WORKSPACE,
  customerId: CUSTOMER,
  memberId: MEMBER,
  userId: USER,
  version: 5,
  displayName: 'Seller customer',
  locationLabel: 'Bengaluru',
};

function opening(client: ReturnType<typeof createCustomerProfileEditClient>) {
  return {
    client,
    workspaceId: WORKSPACE,
    customerId: CUSTOMER,
    memberId: MEMBER,
    userId: USER,
    sessionId: 'session-a',
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe('Actor-bound customer profile read transport', () => {
  it('reads the exact current snapshot using private POST and the expected actor only', async () => {
    const fetcher = jest.fn(async () => Response.json(snapshot));
    const client = createCustomerProfileEditClient('https://example.test', { fetch: fetcher });
    const current = Object.freeze(opening(client));
    const controller = new AbortController();
    await expect(
      readCustomerProfileOpening(client, current, (candidate) => candidate === current, {
        signal: controller.signal,
      })
    ).resolves.toEqual(snapshot);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(
      new URL(
        `https://example.test/api/workspaces/${WORKSPACE}/inbox/customers/${CUSTOMER}/profile/actor-bound`
      ),
      expect.objectContaining({
        method: 'POST',
        cache: 'no-store',
        signal: controller.signal,
        body: JSON.stringify({ expectedMemberId: MEMBER, expectedUserId: USER }),
        headers: { 'content-type': 'application/json', Accept: 'application/json' },
      })
    );
  });

  it.each(['workspaceId', 'customerId', 'memberId', 'userId'] as const)(
    'refuses the response with a different %s',
    async (field) => {
      const client = createCustomerProfileEditClient('https://example.test', {
        fetch: async () => Response.json({ ...snapshot, [field]: OTHER }),
      });
      await expect(
        readCustomerProfileOpening(client, opening(client), () => true)
      ).rejects.toMatchObject({ status: 502, code: 'response_actor_mismatch' });
    }
  );

  it('refuses a stale, unbound, aborted or identity-invalid opening before reading credentials', async () => {
    const fetcher = jest.fn(async () => Response.json(snapshot));
    const cookie = jest.fn(async () => 'session=synthetic');
    const client = createCustomerProfileEditClient('https://example.test', {
      fetch: fetcher,
      auth: { usesBrowserCookies: false, getCookie: cookie },
    });
    const other = createCustomerProfileEditClient('https://example.test', { fetch: fetcher });
    const current = opening(client);
    const controller = new AbortController();
    controller.abort();
    await expect(readCustomerProfileOpening(client, current, () => false)).rejects.toBeInstanceOf(
      CustomerProfileEditRetiredError
    );
    await expect(
      readCustomerProfileOpening(client, current, () => true, { signal: controller.signal })
    ).rejects.toBeInstanceOf(CustomerProfileEditRetiredError);
    await expect(
      readCustomerProfileOpening(client, { ...current, client: other }, () => true)
    ).rejects.toBeInstanceOf(CustomerProfileEditRetiredError);
    await expect(
      readCustomerProfileOpening(client, { ...current, sessionId: '' }, () => true)
    ).rejects.toBeInstanceOf(CustomerProfileEditRetiredError);
    await expect(
      readCustomerProfileOpening(client, { ...current, userId: '' }, () => true)
    ).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    expect(cookie).not.toHaveBeenCalled();
  });

  it.each(['workspaceId', 'customerId', 'memberId', 'userId', 'sessionId', 'client'] as const)(
    'rejects a mutated %s before exposing a delayed read',
    async (field) => {
      const pending = deferred<Response>();
      const client = createCustomerProfileEditClient('https://example.test', {
        fetch: () => pending.promise,
      });
      const current = opening(client);
      const response = Response.json(snapshot);
      const decode = jest.spyOn(response, 'json');
      const result = readCustomerProfileOpening(client, current, () => true);
      Object.assign(current, {
        [field]: field === 'client' ? createCustomerProfileEditClient('https://other.test') : OTHER,
      });
      pending.resolve(response);
      await expect(result).rejects.toBeInstanceOf(CustomerProfileEditRetiredError);
      expect(decode).not.toHaveBeenCalled();
    }
  );

  it.each([401, 403, 404, 500])(
    'preserves only a concrete late authorization refusal status (%s)',
    async (status) => {
      const pending = deferred<Response>();
      const client = createCustomerProfileEditClient('https://example.test', {
        fetch: () => pending.promise,
      });
      const current = opening(client);
      let live = true;
      const result = readCustomerProfileOpening(client, current, () => live);
      const response = Response.json(
        { error: { code: 'private', message: 'not for the retired opening' } },
        { status }
      );
      const decode = jest.spyOn(response, 'json');
      live = false;
      pending.resolve(response);
      if (status === 500)
        await expect(result).rejects.toBeInstanceOf(CustomerProfileEditRetiredError);
      else
        await expect(result).rejects.toMatchObject({
          status,
          code: 'unknown_error',
          message: 'Request failed.',
        });
      expect(decode).not.toHaveBeenCalled();
    }
  );

  it('does not decode a successful non-200 response as a profile snapshot', async () => {
    const response = Response.json(snapshot, { status: 201 });
    const decode = jest.spyOn(response, 'json');
    const client = createCustomerProfileEditClient('https://example.test', {
      fetch: async () => response,
    });
    await expect(
      readCustomerProfileOpening(client, opening(client), () => true)
    ).rejects.toMatchObject({ status: 502, code: 'response_actor_mismatch' });
    expect(decode).not.toHaveBeenCalled();
  });

  it('preserves the real current error without dispatching twice', async () => {
    const fetcher = jest.fn(async () =>
      Response.json({ error: { code: 'forbidden', message: 'Access denied' } }, { status: 403 })
    );
    const client = createCustomerProfileEditClient('https://example.test', { fetch: fetcher });
    await expect(
      readCustomerProfileOpening(client, opening(client), () => true)
    ).rejects.toMatchObject({ status: 403, code: 'forbidden' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])(
    'rechecks opening when response JSON decoding rejects (current=%s)',
    async (current) => {
      const entered = deferred<void>();
      const decoding = deferred<unknown>();
      const failure = new SyntaxError('malformed response');
      const response = Response.json(snapshot);
      jest.spyOn(response, 'json').mockImplementation(() => {
        entered.resolve();
        return decoding.promise;
      });
      const client = createCustomerProfileEditClient('https://example.test', {
        fetch: async () => response,
      });
      let live = true;
      const result = readCustomerProfileOpening(client, opening(client), () => live);
      await entered.promise;
      live = current;
      decoding.reject(failure);
      if (current) await expect(result).rejects.toBe(failure);
      else await expect(result).rejects.toBeInstanceOf(CustomerProfileEditRetiredError);
    }
  );

  it('drops a success body that finished parsing after its opening retired', async () => {
    const entered = deferred<void>();
    const decoding = deferred<unknown>();
    const response = Response.json(snapshot);
    jest.spyOn(response, 'json').mockImplementation(() => {
      entered.resolve();
      return decoding.promise;
    });
    const client = createCustomerProfileEditClient('https://example.test', {
      fetch: async () => response,
    });
    let live = true;
    const result = readCustomerProfileOpening(client, opening(client), () => live);
    await entered.promise;
    live = false;
    decoding.resolve(snapshot);
    await expect(result).rejects.toBeInstanceOf(CustomerProfileEditRetiredError);
  });

  it.each([401, 500])(
    'does not expose a decoded error from an opening retired during JSON parsing (%s)',
    async (status) => {
      const entered = deferred<void>();
      const decoding = deferred<unknown>();
      const response = Response.json(
        { error: { code: 'unknown_error', message: 'private' } },
        { status }
      );
      jest.spyOn(response, 'json').mockImplementation(() => {
        entered.resolve();
        return decoding.promise;
      });
      const client = createCustomerProfileEditClient('https://example.test', {
        fetch: async () => response,
      });
      let live = true;
      const result = readCustomerProfileOpening(client, opening(client), () => live);
      await entered.promise;
      live = false;
      decoding.resolve({ error: { code: 'unknown_error', message: 'private' } });
      if (status === 401)
        await expect(result).rejects.toMatchObject({
          status,
          code: 'unknown_error',
          message: 'Request failed.',
        });
      else await expect(result).rejects.toBeInstanceOf(CustomerProfileEditRetiredError);
    }
  );
});

describe('Profile transport authority and failure recovery', () => {
  it('requires the captured upstream authority after native cookie acquisition', async () => {
    const cookie = deferred<string>();
    const fetcher = jest.fn(async () => Response.json(snapshot));
    let upstream = true;
    const client = createCustomerProfileEditClient('https://example.test', {
      fetch: fetcher,
      auth: {
        usesBrowserCookies: false,
        getCookie: () => cookie.promise,
        captureRequestCurrent: () => () => upstream,
      },
    });
    const result = readCustomerProfileOpening(client, opening(client), () => true);
    upstream = false;
    cookie.resolve('session=synthetic');
    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'rechecks a still-current 401 once, with or without configured recheck (%s)',
    async (withRecheck) => {
      const fetcher = jest.fn(async () =>
        Response.json({ error: { code: 'unauthorized', message: 'Sign in' } }, { status: 401 })
      );
      const onUnauthorized = jest.fn();
      const client = createCustomerProfileEditClient('https://example.test', {
        fetch: fetcher,
        auth: {
          usesBrowserCookies: true,
          ...(withRecheck ? { onUnauthorized } : {}),
        },
      });
      await expect(
        readCustomerProfileOpening(client, opening(client), () => true)
      ).rejects.toMatchObject({ status: 401 });
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(onUnauthorized).toHaveBeenCalledTimes(withRecheck ? 1 : 0);
    }
  );

  it.each([true, false])(
    'preserves underlying transport failure only if current (%s)',
    async (current) => {
      const pending = deferred<Response>();
      const failure = new TypeError('network');
      const client = createCustomerProfileEditClient('https://example.test', {
        fetch: () => pending.promise,
      });
      let live = true;
      const result = readCustomerProfileOpening(client, opening(client), () => live);
      live = current;
      pending.reject(failure);
      if (current) await expect(result).rejects.toBe(failure);
      else await expect(result).rejects.toBeInstanceOf(CustomerProfileEditRetiredError);
    }
  );

  it('accepts a same-version no-op patch and refuses a mismatched location', async () => {
    const client = createCustomerProfileEditClient('https://example.test', {
      fetch: async () => Response.json(snapshot),
    });
    const attempt: CustomerProfileEditAttempt = {
      ...opening(client),
      expectedVersion: snapshot.version,
    };
    await expect(
      saveCustomerProfileEdit(
        client,
        attempt,
        { locationLabel: snapshot.locationLabel },
        () => true
      )
    ).resolves.toEqual(snapshot);
    await expect(
      saveCustomerProfileEdit(client, attempt, { locationLabel: 'Chennai' }, () => true)
    ).rejects.toMatchObject({ status: 502, code: 'response_actor_mismatch' });
  });

  it('rejects a mutation attempt when its version changes while the response is in flight', async () => {
    const pending = deferred<Response>();
    const client = createCustomerProfileEditClient('https://example.test', {
      fetch: () => pending.promise,
    });
    const attempt = { ...opening(client), expectedVersion: 4 };
    const response = Response.json(snapshot);
    const decode = jest.spyOn(response, 'json');
    const result = saveCustomerProfileEdit(
      client,
      attempt,
      { displayName: snapshot.displayName },
      () => true
    );
    attempt.expectedVersion = 5;
    pending.resolve(response);
    await expect(result).rejects.toBeInstanceOf(CustomerProfileEditRetiredError);
    expect(decode).not.toHaveBeenCalled();
  });
});
