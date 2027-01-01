import {
  addCustomerTagLink,
  createCustomerTagsClient,
  CustomerTagOpeningRetiredError,
  readCustomerTagPage,
  readWorkspaceTagPage,
  removeCustomerTagLink,
  type CustomerTagOpening,
} from '../src/customerTags';
import { ApiError } from '../src/errors';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor = { workspaceId: uuid(1), memberId: uuid(2), userId: uuid(3) };
const customerId = uuid(4);
const tag = { id: uuid(5), name: 'ＶＩＰ' };
const baseResponse = { actor, customerId, customerVersion: 2, tag, state: 'linked', changed: true };

function harness(response: Response, auth?: { getCookie: () => Promise<string> }) {
  const observed: Request[] = [];
  const fetchMock: typeof fetch = async (input, init) => {
    observed.push(new Request(input, init));
    return response;
  };
  const client = createCustomerTagsClient('https://api.example.test', {
    fetch: fetchMock,
    ...(auth ? { auth: { usesBrowserCookies: false, getCookie: auth.getCookie } } : {}),
  });
  const opening: CustomerTagOpening = Object.freeze({
    client,
    ...actor,
    customerId,
    sessionId: 'TEST-ONLY opening',
  });
  return { client, opening, observed };
}

describe('current customer tag SDK', () => {
  it('uses real typed POST with normalized display name, exact actor headers, expected version and no-store', async () => {
    const h = harness(Response.json(baseResponse));
    const got = await addCustomerTagLink(h.client, h.opening, () => true, {
      expectedCustomerVersion: 1,
      tag: { kind: 'name', name: ' vip ' },
    });
    expect(got).toEqual(baseResponse);
    const request = h.observed[0]!;
    expect(request.method).toBe('POST');
    expect(new URL(request.url).pathname).toBe(
      `/api/workspaces/${actor.workspaceId}/inbox/customers/${customerId}/tags`
    );
    expect(request.cache).toBe('no-store');
    expect(request.headers.get('x-expected-member-id')).toBe(actor.memberId);
    expect(request.headers.get('x-expected-user-id')).toBe(actor.userId);
    expect(await request.json()).toEqual({
      expectedCustomerVersion: 1,
      tag: { kind: 'name', name: 'vip' },
    });
    expect(new URL(request.url).search).toBe('');
  });
  it('uses DELETE only for the selected customer association', async () => {
    const h = harness(Response.json({ ...baseResponse, state: 'unlinked' }));
    await removeCustomerTagLink(h.client, h.opening, () => true, tag.id, {
      expectedCustomerVersion: 1,
    });
    expect(h.observed[0]?.method).toBe('DELETE');
    expect(new URL(h.observed[0]!.url).pathname).toBe(
      `/api/workspaces/${actor.workspaceId}/inbox/customers/${customerId}/tags/${tag.id}`
    );
    expect(await h.observed[0]!.json()).toEqual({ expectedCustomerVersion: 1 });
  });
  it('reads separate scoped pages and no private name in the URL', async () => {
    const workspace = harness(Response.json({ actor, items: [tag], nextCursor: 'opaque' }));
    await readWorkspaceTagPage(workspace.client, workspace.opening, () => true, 'cursor');
    expect(new URL(workspace.observed[0]!.url).search).toBe('?cursor=cursor');
    const assigned = harness(
      Response.json({ actor, customerId, customerVersion: 1, items: [tag], nextCursor: null })
    );
    expect(await readCustomerTagPage(assigned.client, assigned.opening, () => true)).toMatchObject({
      customerId,
      customerVersion: 1,
      items: [tag],
    });
  });
  it.each([
    { ...baseResponse, actor: { ...actor, userId: uuid(9) } },
    { ...baseResponse, customerId: uuid(9) },
    { ...baseResponse, customerVersion: 1 },
    { ...baseResponse, state: 'unlinked' },
    { ...baseResponse, tag: { ...tag, name: 'Other' } },
  ])('rejects untrusted mutation receipts without replay', async (body) => {
    const h = harness(Response.json(body));
    await expect(
      addCustomerTagLink(h.client, h.opening, () => true, {
        expectedCustomerVersion: 1,
        tag: { kind: 'name', name: 'vip' },
      })
    ).rejects.toThrow();
    expect(h.observed).toHaveLength(1);
  });
  it('retired opening sends nothing, even during native credential acquisition', async () => {
    let release!: (cookie: string) => void;
    let requested!: () => void;
    const reached = new Promise<void>((r) => {
      requested = r;
    });
    let current = true;
    const h = harness(Response.json(baseResponse), {
      getCookie: () =>
        new Promise<string>((r) => {
          release = r;
          requested();
        }),
    });
    const pending = addCustomerTagLink(h.client, h.opening, () => current, {
      expectedCustomerVersion: 1,
      tag: { kind: 'name', name: 'vip' },
    });
    await reached;
    current = false;
    release('session=TEST');
    await expect(pending).rejects.toBeInstanceOf(CustomerTagOpeningRetiredError);
    expect(h.observed).toHaveLength(0);
    await expect(readCustomerTagPage(h.client, h.opening, () => false)).rejects.toBeInstanceOf(
      CustomerTagOpeningRetiredError
    );
  });
  it('preserves real refusal status, never decodes a retired response body', async () => {
    let current = true;
    const response = Response.json(
      { error: { code: 'forbidden', message: 'PRIVATE' } },
      { status: 403 }
    );
    const original = response.json.bind(response);
    response.json = jest.fn(original);
    const client = createCustomerTagsClient('https://api.example.test', {
      fetch: async () => {
        current = false;
        return response;
      },
    });
    const opening = Object.freeze({ client, ...actor, customerId, sessionId: 'session' });
    const error = await readCustomerTagPage(client, opening, () => current).catch(
      (e: unknown) => e
    );
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 403, message: 'Request failed' });
    expect(response.json).not.toHaveBeenCalled();
  });
  it('does not release a decoding error after the opening retires', async () => {
    let release!: () => void;
    let reached!: () => void;
    const decoding = new Promise<void>((done) => {
      reached = done;
    });
    let current = true;
    const response = Response.json(baseResponse);
    response.json = jest.fn(
      () =>
        new Promise((_, reject) => {
          release = () => reject(new Error('PRIVATE body'));
          reached();
        })
    );
    const client = createCustomerTagsClient('https://api.example.test', {
      fetch: async () => response,
    });
    const opening = Object.freeze({ client, ...actor, customerId, sessionId: 'session' });
    const pending = readCustomerTagPage(client, opening, () => current);
    await decoding;
    current = false;
    release();
    await expect(pending).rejects.toBeInstanceOf(CustomerTagOpeningRetiredError);
  });
});

it('preserves a retired browser 401 without invoking its captured session recheck', async () => {
  let current = true;
  const recheck = jest.fn();
  const response = Response.json(
    { error: { code: 'unauthorized', message: 'PRIVATE' } },
    { status: 401 }
  );
  const decode = jest.spyOn(response, 'json');
  const client = createCustomerTagsClient('https://api.example.test', {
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
  const opening = Object.freeze({ client, ...actor, customerId, sessionId: 'session' });
  await expect(readCustomerTagPage(client, opening, () => current)).rejects.toMatchObject({
    status: 401,
  });
  expect(recheck).not.toHaveBeenCalled();
  expect(decode).not.toHaveBeenCalled();
});

describe('exact tag opening and outcome rejection paths', () => {
  it('rejects invalid opening ids, empty sessions, foreign clients and aborted attempts before fetch', async () => {
    const h = harness(Response.json(baseResponse));
    const other = harness(Response.json(baseResponse));
    for (const invalid of [
      { ...h.opening, workspaceId: 'invalid' },
      { ...h.opening, userId: 'invalid' },
      { ...h.opening, memberId: 'invalid' },
      { ...h.opening, customerId: 'invalid' },
    ]) {
      await expect(readCustomerTagPage(h.client, invalid, () => true)).rejects.toThrow(
        'Invalid customer tag opening.'
      );
    }
    for (const retired of [
      { ...h.opening, client: other.client },
      { ...h.opening, sessionId: '' },
    ]) {
      await expect(readCustomerTagPage(h.client, retired, () => true)).rejects.toBeInstanceOf(
        CustomerTagOpeningRetiredError
      );
    }
    const abort = new AbortController();
    abort.abort();
    await expect(
      readCustomerTagPage(h.client, h.opening, () => true, undefined, abort.signal)
    ).rejects.toBeInstanceOf(CustomerTagOpeningRetiredError);
    expect(h.observed).toHaveLength(0);
    expect(other.observed).toHaveLength(0);
  });

  it('preserves a current native refusal with exactly one unauthorized recheck and no replay', async () => {
    const recheck = jest.fn();
    const fetchMock = jest.fn(async () =>
      Response.json({ error: { code: 'unauthorized', message: 'Sign in again' } }, { status: 401 })
    );
    const client = createCustomerTagsClient('https://api.example.test', {
      fetch: fetchMock,
      auth: {
        usesBrowserCookies: false,
        getCookie: async () => 'session=TEST',
        onUnauthorized: recheck,
      },
    });
    const opening = Object.freeze({ client, ...actor, customerId, sessionId: 'session' });
    await expect(readCustomerTagPage(client, opening, () => true)).rejects.toMatchObject({
      status: 401,
      code: 'unauthorized',
      message: 'Sign in again',
    });
    expect(recheck).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('preserves a current transport failure without replay', async () => {
    const networkError = new Error('network unavailable');
    const fetchMock = jest.fn(async () => {
      throw networkError;
    });
    const client = createCustomerTagsClient('https://api.example.test', { fetch: fetchMock });
    const opening = Object.freeze({ client, ...actor, customerId, sessionId: 'session' });
    await expect(readCustomerTagPage(client, opening, () => true)).rejects.toBe(networkError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects retired non-refusal bodies without decoding', async () => {
    let current = true;
    const response = Response.json(baseResponse);
    const decode = jest.spyOn(response, 'json');
    const client = createCustomerTagsClient('https://api.example.test', {
      fetch: async () => {
        current = false;
        return response;
      },
    });
    const opening = Object.freeze({ client, ...actor, customerId, sessionId: 'session' });
    await expect(readCustomerTagPage(client, opening, () => current)).rejects.toBeInstanceOf(
      CustomerTagOpeningRetiredError
    );
    expect(decode).not.toHaveBeenCalled();
  });

  it('rejects an unexpected successful status and malformed current body', async () => {
    const status = harness(Response.json(baseResponse, { status: 201 }));
    await expect(readCustomerTagPage(status.client, status.opening, () => true)).rejects.toThrow(
      'Unexpected customer tag response.'
    );
    const malformed = harness(new Response('not json'));
    await expect(
      readCustomerTagPage(malformed.client, malformed.opening, () => true)
    ).rejects.toThrow('Invalid customer tag response.');
    expect(status.observed).toHaveLength(1);
    expect(malformed.observed).toHaveLength(1);
  });

  it.each([401, 403, 404, 409])(
    'does not expose a private error body decoded after retirement (status %i)',
    async (status) => {
      let current = true;
      let release!: (body: unknown) => void;
      let reached!: () => void;
      const decoding = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const response = new Response(null, { status });
      response.json = jest.fn(
        () =>
          new Promise((resolve) => {
            release = resolve;
            reached();
          })
      );
      const client = createCustomerTagsClient('https://api.example.test', {
        fetch: async () => response,
      });
      const opening = Object.freeze({ client, ...actor, customerId, sessionId: 'session' });
      const pending = readCustomerTagPage(client, opening, () => current);
      await decoding;
      current = false;
      release({ error: { code: 'private_error', message: 'PRIVATE' } });
      if (status === 409) {
        await expect(pending).rejects.toBeInstanceOf(CustomerTagOpeningRetiredError);
      } else {
        await expect(pending).rejects.toMatchObject({
          status,
          code: 'unknown_error',
          message: 'Request failed',
        });
      }
    }
  );

  it.each([
    { ...actor, workspaceId: uuid(9) },
    { ...actor, memberId: uuid(9) },
  ])('rejects a page with a foreign workspace or member', async (foreignActor) => {
    const h = harness(Response.json({ actor: foreignActor, items: [tag], nextCursor: null }));
    await expect(readWorkspaceTagPage(h.client, h.opening, () => true)).rejects.toThrow(
      'Unexpected customer tag actor.'
    );
    expect(h.observed).toHaveLength(1);
  });

  it('rejects an assigned page attesting another customer', async () => {
    const h = harness(
      Response.json({
        actor,
        customerId: uuid(9),
        customerVersion: 1,
        items: [tag],
        nextCursor: null,
      })
    );
    await expect(readCustomerTagPage(h.client, h.opening, () => true)).rejects.toThrow(
      'Unexpected customer tag customer.'
    );
    expect(h.observed).toHaveLength(1);
  });

  it('accepts exact existing-tag no-op without advancing version, but rejects mismatched receipts', async () => {
    const input = { expectedCustomerVersion: 1, tag: { kind: 'existing' as const, tagId: tag.id } };
    const noop = { ...baseResponse, changed: false, customerVersion: 1 };
    const h = harness(Response.json(noop));
    expect(await addCustomerTagLink(h.client, h.opening, () => true, input)).toEqual(noop);
    expect(await h.observed[0]!.json()).toEqual(input);
    for (const invalid of [
      { ...noop, tag: { ...tag, id: uuid(9) } },
      { ...noop, customerVersion: 2 },
    ]) {
      const other = harness(Response.json(invalid));
      await expect(
        addCustomerTagLink(other.client, other.opening, () => true, input)
      ).rejects.toThrow();
      expect(other.observed).toHaveLength(1);
    }
  });

  it('rejects a removal receipt for another tag instead of inferring success', async () => {
    const h = harness(
      Response.json({ ...baseResponse, state: 'unlinked', tag: { ...tag, id: uuid(9) } })
    );
    await expect(
      removeCustomerTagLink(h.client, h.opening, () => true, tag.id, {
        expectedCustomerVersion: 1,
      })
    ).rejects.toThrow('Unexpected removed tag.');
    expect(h.observed).toHaveLength(1);
  });

  it('honors an upstream authority refusal before native credentials or transport', async () => {
    const getCookie = jest.fn(async () => 'session=TEST');
    const fetchMock = jest.fn(async () => Response.json(baseResponse));
    const client = createCustomerTagsClient('https://api.example.test', {
      fetch: fetchMock,
      auth: {
        usesBrowserCookies: false,
        getCookie,
        captureRequestCurrent: () => () => false,
      },
    });
    const opening = Object.freeze({ client, ...actor, customerId, sessionId: 'session' });
    await expect(readCustomerTagPage(client, opening, () => true)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(getCookie).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['workspaceId', 'userId', 'memberId', 'customerId', 'sessionId'] as const)(
    'does not dispatch when the captured %s changes during credential lookup',
    async (key) => {
      let release!: (cookie: string) => void;
      let reached!: () => void;
      const lookup = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const h = harness(Response.json(baseResponse), {
        getCookie: () =>
          new Promise<string>((resolve) => {
            release = resolve;
            reached();
          }),
      });
      const mutableOpening = { ...h.opening };
      const pending = readCustomerTagPage(h.client, mutableOpening, () => true);
      await lookup;
      mutableOpening[key] = uuid(9);
      release('session=TEST');
      await expect(pending).rejects.toBeInstanceOf(CustomerTagOpeningRetiredError);
      expect(h.observed).toHaveLength(0);
    }
  );
});
