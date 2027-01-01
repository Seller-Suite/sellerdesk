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
