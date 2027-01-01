import {
  createCustomerProfileEditClient,
  CustomerProfileEditRetiredError,
  saveCustomerProfileEdit,
  type CustomerProfileEditAttempt,
} from '../src/customerProfileEdit';

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const CUSTOMER = '22222222-2222-4222-8222-222222222222';
const MEMBER = '33333333-3333-4333-8333-333333333333';
const USER = '44444444-4444-4444-8444-444444444444';
const SAVED = {
  workspaceId: WORKSPACE,
  customerId: CUSTOMER,
  memberId: MEMBER,
  userId: USER,
  version: 2,
  displayName: 'New name',
  locationLabel: null,
};

/** Promise barrier for intentionally late synthetic transport or cookie. */
function defer<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** One captured actor, member, session, customer and version. */
function opening(
  client: ReturnType<typeof createCustomerProfileEditClient>
): CustomerProfileEditAttempt {
  return Object.freeze({
    client,
    workspaceId: WORKSPACE,
    customerId: CUSTOMER,
    memberId: MEMBER,
    userId: USER,
    sessionId: 'session',
    expectedVersion: 1,
  });
}

it('sends only attested versioned fields privately with no-store', async () => {
  const fetcher = jest.fn(async () => Response.json(SAVED));
  const client = createCustomerProfileEditClient('https://example.test', {
    fetch: fetcher,
    auth: { usesBrowserCookies: true },
  });
  const attempt = opening(client);
  expect(
    await saveCustomerProfileEdit(
      client,
      attempt,
      { displayName: ' New name ', locationLabel: null },
      (value) => value === attempt
    )
  ).toEqual(SAVED);
  expect(fetcher).toHaveBeenCalledWith(
    new URL(`https://example.test/api/workspaces/${WORKSPACE}/inbox/customers/${CUSTOMER}`),
    expect.objectContaining({
      method: 'PATCH',
      cache: 'no-store',
      credentials: 'include',
      body: JSON.stringify({
        expectedMemberId: MEMBER,
        expectedUserId: USER,
        expectedVersion: 1,
        displayName: 'New name',
        locationLabel: null,
      }),
    })
  );
});

it('blocks invalid identity fields and a retired opening before credentials or request', async () => {
  const cookie = jest.fn(async () => 'session=test');
  const fetcher = jest.fn(async () => Response.json(SAVED));
  const client = createCustomerProfileEditClient('https://example.test', {
    fetch: fetcher,
    auth: { usesBrowserCookies: false, getCookie: cookie },
  });
  const attempt = opening(client);
  await expect(
    saveCustomerProfileEdit(client, attempt, { displayName: 'New name' }, () => false)
  ).rejects.toBeInstanceOf(CustomerProfileEditRetiredError);
  await expect(
    saveCustomerProfileEdit(
      client,
      attempt,
      { displayName: 'New name', phoneE164: 'private' } as never,
      () => true
    )
  ).rejects.toThrow();
  expect(cookie).not.toHaveBeenCalled();
  expect(fetcher).not.toHaveBeenCalled();
});

it('checks exact opening after native cookie lookup before dispatch', async () => {
  const cookie = defer<string>();
  const fetcher = jest.fn(async () => Response.json(SAVED));
  let current = true;
  const client = createCustomerProfileEditClient('https://example.test', {
    fetch: fetcher,
    auth: { usesBrowserCookies: false, getCookie: () => cookie.promise },
  });
  const attempt = opening(client);
  const result = saveCustomerProfileEdit(
    client,
    attempt,
    { displayName: 'New name' },
    () => current
  );
  current = false;
  cookie.resolve('session=test');
  await expect(result).rejects.toBeInstanceOf(CustomerProfileEditRetiredError);
  expect(fetcher).not.toHaveBeenCalled();
});

it.each([
  { ...SAVED, customerId: MEMBER },
  { ...SAVED, memberId: CUSTOMER },
  { ...SAVED, userId: CUSTOMER },
  { ...SAVED, workspaceId: CUSTOMER },
  { ...SAVED, version: 7 },
  { ...SAVED, displayName: 'Different name' },
  { ...SAVED, phoneE164: 'private' },
])('refuses a mismatched or overbroad response', async (body) => {
  const client = createCustomerProfileEditClient('https://example.test', {
    fetch: async () => Response.json(body),
  });
  const attempt = opening(client);
  await expect(
    saveCustomerProfileEdit(client, attempt, { displayName: 'New name' }, () => true)
  ).rejects.toThrow();
});

it.each([200, 401, 403, 404])('does not decode late private bodies (%s)', async (status) => {
  const pending = defer<Response>();
  const client = createCustomerProfileEditClient('https://example.test', {
    fetch: () => pending.promise,
  });
  const attempt = opening(client);
  let current = true;
  const result = saveCustomerProfileEdit(
    client,
    attempt,
    { displayName: 'New name' },
    () => current
  );
  const response = Response.json(SAVED, { status });
  const decode = jest.spyOn(response, 'json');
  current = false;
  pending.resolve(response);
  if (status === 200) await expect(result).rejects.toBeInstanceOf(CustomerProfileEditRetiredError);
  else
    await expect(result).rejects.toMatchObject({ name: 'ApiError', status, code: 'unknown_error' });
  expect(decode).not.toHaveBeenCalled();
});

it('retains the actual 409 error without any retry', async () => {
  const fetcher = jest.fn(async () =>
    Response.json(
      { error: { code: 'customer_version_conflict', message: 'Reload' } },
      { status: 409 }
    )
  );
  const client = createCustomerProfileEditClient('https://example.test', { fetch: fetcher });
  await expect(
    saveCustomerProfileEdit(client, opening(client), { displayName: 'New name' }, () => true)
  ).rejects.toMatchObject({ status: 409, code: 'customer_version_conflict' });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('preserves late 401 from captured browser authority without rechecking a retired opening', async () => {
  let current = true;
  const recheck = jest.fn();
  const response = Response.json(
    { error: { code: 'unauthorized', message: 'PRIVATE' } },
    { status: 401 }
  );
  const decode = jest.spyOn(response, 'json');
  const client = createCustomerProfileEditClient('https://example.test', {
    auth: {
      usesBrowserCookies: true,
      captureRequestCurrent: () => () => true,
      captureUnauthorized: () => recheck,
    },
    fetch: async () => {
      current = false;
      return response;
    },
  });
  await expect(
    saveCustomerProfileEdit(client, opening(client), { displayName: 'New name' }, () => current)
  ).rejects.toMatchObject({ status: 401, code: 'unknown_error' });
  expect(recheck).not.toHaveBeenCalled();
  expect(decode).not.toHaveBeenCalled();
});
