import { ApiError } from '../src/errors';
import {
  createCustomerNotesClient,
  readCustomerNotes,
  CustomerNotesAttemptRetiredError,
  type CustomerNotesAttempt,
} from '../src/customerNotes';

const workspaceId = '00000000-0000-4000-8000-000000000001';
const customerId = '00000000-0000-4000-8000-000000000002';
const memberId = '00000000-0000-4000-8000-000000000003';
const userId = '00000000-0000-4000-8000-000000000004';
const stamp = '2027-01-01T00:00:00.000Z';
const page = {
  workspaceId,
  customerId,
  memberId,
  nextCursor: null,
  items: [
    {
      id: '00000000-0000-4000-8000-000000000005',
      body: 'TEST-ONLY note',
      createdAt: stamp,
      updatedAt: stamp,
    },
  ],
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function response(value: unknown = page, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Cache-Control': 'private, no-store' },
  });
}
function attemptFor(client: CustomerNotesAttempt['client']): CustomerNotesAttempt {
  return Object.freeze({
    client,
    workspaceId,
    customerId,
    memberId,
    userId,
    sessionId: 'synthetic-session',
  });
}

it('uses a strict private actor body, no cache, and validates exact returned scope', async () => {
  const fetch = jest.fn(async () => response());
  const client = createCustomerNotesClient('http://notes.test/', { fetch });
  const attempt = attemptFor(client);
  await expect(
    readCustomerNotes(client, attempt, () => true, { cursor: 'opaque' })
  ).resolves.toEqual(page);
  expect(fetch).toHaveBeenCalledWith(
    `http://notes.test/api/workspaces/${workspaceId}/inbox/customers/${customerId}/notes/actor-bound`,
    expect.objectContaining({
      method: 'POST',
      cache: 'no-store',
      body: JSON.stringify({
        expectedMemberId: memberId,
        expectedUserId: userId,
        cursor: 'opaque',
      }),
    })
  );
  fetch.mockResolvedValueOnce(response({ ...page, customerId: workspaceId }));
  await expect(readCustomerNotes(client, attempt, () => true)).rejects.toBeInstanceOf(ApiError);
  fetch.mockResolvedValueOnce(
    response({ ...page, items: [{ ...page.items[0], authorMemberId: memberId }] })
  );
  await expect(readCustomerNotes(client, attempt, () => true)).rejects.toMatchObject({
    status: 502,
  });
});

it('retires before dispatch even after asynchronous native credential acquisition', async () => {
  const cookie = deferred<string>();
  const fetch = jest.fn(async () => response());
  const client = createCustomerNotesClient('http://notes.test', {
    fetch,
    auth: { usesBrowserCookies: false, getCookie: () => cookie.promise },
  });
  let current = true;
  const pending = readCustomerNotes(client, attemptFor(client), () => current);
  current = false;
  cookie.resolve('synthetic=test');
  await expect(pending).rejects.toBeInstanceOf(CustomerNotesAttemptRetiredError);
  expect(fetch).not.toHaveBeenCalled();
});

it('discards a retired success and preserves only actual refusal status without decoding its body', async () => {
  const first = deferred<Response>();
  const fetch = jest.fn(() => first.promise);
  const client = createCustomerNotesClient('http://notes.test', { fetch });
  let current = true;
  const pending = readCustomerNotes(client, attemptFor(client), () => current);
  current = false;
  const late = response();
  const decode = jest.spyOn(late, 'json');
  first.resolve(late);
  await expect(pending).rejects.toBeInstanceOf(CustomerNotesAttemptRetiredError);
  expect(decode).not.toHaveBeenCalled();

  const second = deferred<Response>();
  fetch.mockImplementationOnce(() => second.promise);
  current = true;
  const refused = readCustomerNotes(client, attemptFor(client), () => current);
  current = false;
  const noAccess = response({ secret: 'TEST-ONLY secret' }, 403);
  const decodeRefusal = jest.spyOn(noAccess, 'json');
  second.resolve(noAccess);
  await expect(refused).rejects.toMatchObject({
    status: 403,
    message: 'Customer notes request failed.',
  });
  expect(decodeRefusal).not.toHaveBeenCalled();
});

it('does not retain content when opening retires during response decoding', async () => {
  const held = deferred<unknown>();
  const body = response();
  const decode = jest.spyOn(body, 'json').mockImplementation(() => held.promise);
  const client = createCustomerNotesClient('http://notes.test', {
    fetch: jest.fn(async () => body),
  });
  let current = true;
  const pending = readCustomerNotes(client, attemptFor(client), () => current);
  await Promise.resolve();
  expect(decode).toHaveBeenCalled();
  current = false;
  held.resolve(page);
  await expect(pending).rejects.toBeInstanceOf(CustomerNotesAttemptRetiredError);
});

it('refuses a different client, missing session, or already aborted opening before transport', async () => {
  const fetch = jest.fn(async () => response());
  const client = createCustomerNotesClient('http://notes.test', { fetch });
  const other = createCustomerNotesClient('http://other.test', { fetch });
  const aborted = new AbortController();
  aborted.abort();
  await expect(readCustomerNotes(client, attemptFor(other), () => true)).rejects.toBeInstanceOf(
    CustomerNotesAttemptRetiredError
  );
  await expect(
    readCustomerNotes(client, { ...attemptFor(client), sessionId: '' }, () => true)
  ).rejects.toBeInstanceOf(CustomerNotesAttemptRetiredError);
  await expect(
    readCustomerNotes(client, attemptFor(client), () => true, { signal: aborted.signal })
  ).rejects.toBeInstanceOf(CustomerNotesAttemptRetiredError);
  expect(fetch).not.toHaveBeenCalled();
});

it('honors upstream authentication proof and runs the session recheck only for a current 401', async () => {
  const fetch = jest.fn(async () => response({ secret: 'TEST-ONLY private' }, 401));
  const recheck = jest.fn();
  let upstream = false;
  const client = createCustomerNotesClient('http://notes.test', {
    fetch,
    auth: {
      usesBrowserCookies: true,
      captureRequestCurrent: () => () => upstream,
      onUnauthorized: recheck,
    },
  });
  const attempt = attemptFor(client);
  await expect(readCustomerNotes(client, attempt, () => true)).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(fetch).not.toHaveBeenCalled();
  expect(recheck).not.toHaveBeenCalled();

  upstream = true;
  await expect(readCustomerNotes(client, attempt, () => true)).rejects.toMatchObject({
    status: 401,
    message: 'Customer notes request failed.',
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(recheck).toHaveBeenCalledTimes(1);
  const held = deferred<Response>();
  fetch.mockImplementationOnce(() => held.promise);
  let current = true;
  const pending = readCustomerNotes(client, attempt, () => current);
  expect(fetch).toHaveBeenCalledTimes(2);
  current = false;
  held.resolve(response({ secret: 'TEST-ONLY private' }, 401));
  await expect(pending).rejects.toMatchObject({
    status: 401,
    message: 'Customer notes request failed.',
  });
  expect(recheck).toHaveBeenCalledTimes(1);
});

it('preserves current transport errors and discards an old HTTP failure', async () => {
  const failure = new Error('TEST-ONLY network loss');
  const fetch = jest.fn(async () => response());
  const client = createCustomerNotesClient('http://notes.test', { fetch });
  const attempt = attemptFor(client);
  fetch.mockRejectedValueOnce(failure);
  await expect(readCustomerNotes(client, attempt, () => true)).rejects.toBe(failure);
  const held = deferred<Response>();
  fetch.mockImplementationOnce(() => held.promise);
  let current = true;
  const pending = readCustomerNotes(client, attempt, () => current);
  current = false;
  held.resolve(response({ secret: 'TEST-ONLY private' }, 500));
  await expect(pending).rejects.toBeInstanceOf(CustomerNotesAttemptRetiredError);
  fetch.mockResolvedValueOnce(response({ secret: 'TEST-ONLY private' }, 503));
  await expect(readCustomerNotes(client, attempt, () => true)).rejects.toMatchObject({
    status: 503,
    message: 'Customer notes request failed.',
  });
});

it.each([
  ['unexpected success status', () => response(page, 201)],
  ['missing no-store', () => new Response(JSON.stringify(page), { status: 200 })],
  [
    'cacheable response',
    () =>
      new Response(JSON.stringify(page), {
        status: 200,
        headers: { 'Cache-Control': 'private, max-age=10' },
      }),
  ],
  ['wrong workspace', () => response({ ...page, workspaceId: customerId })],
  ['wrong member', () => response({ ...page, memberId: customerId })],
  ['nonadvancing cursor', () => response({ ...page, nextCursor: 'opaque' })],
  [
    'malformed JSON',
    () => new Response('{invalid', { status: 200, headers: { 'Cache-Control': 'no-store' } }),
  ],
] as const)('fails closed on %s without exposing private content', async (_label, answer) => {
  const fetch = jest.fn(async () => answer());
  const client = createCustomerNotesClient('http://notes.test', { fetch });
  await expect(
    readCustomerNotes(client, attemptFor(client), () => true, { cursor: 'opaque' })
  ).rejects.toMatchObject({
    status: 502,
    code: 'response_actor_mismatch',
    message: 'Customer notes request failed.',
  });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('rejects a malformed body that finishes after the original attempt is retired', async () => {
  const body = response();
  let rejectBody!: (reason: Error) => void;
  const held = new Promise<unknown>((_resolve, reject) => {
    rejectBody = reject;
  });
  const decode = jest.spyOn(body, 'json').mockImplementation(() => held);
  const client = createCustomerNotesClient('http://notes.test', {
    fetch: jest.fn(async () => body),
  });
  let current = true;
  const pending = readCustomerNotes(client, attemptFor(client), () => current);
  await Promise.resolve();
  expect(decode).toHaveBeenCalled();
  current = false;
  rejectBody(new Error('TEST-ONLY malformed answer'));
  await expect(pending).rejects.toBeInstanceOf(CustomerNotesAttemptRetiredError);
});
