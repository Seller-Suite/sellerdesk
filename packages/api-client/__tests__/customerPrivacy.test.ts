import { ApiError, createApiClient, getCustomerErasureImpact } from '../src';

const WORKSPACE_ID = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
const CUSTOMER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const scope = { workspaceId: WORKSPACE_ID, customerId: CUSTOMER_ID };
const preview = {
  counts: {
    orders: 2,
    shippingSnapshots: 2,
    orderNotes: 1,
    internalNotes: 0,
    orderLineSnapshots: 3,
    paymentEntries: 2,
    paymentReferences: 1,
  },
  orderHistoryBlocksErasure: true,
  execution: 'not_supported',
  financialRetentionPolicy: 'unresolved',
};

/** Builds the real typed client around a synthetic response. */
function createClient(response: Response) {
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
    async () => response
  );
  return { client: createApiClient('http://api.test', { fetch: fetchMock }), fetchMock };
}

describe('getCustomerErasureImpact', () => {
  it('reads one customer with a bare, uncached GET, forwards the abort signal and validates the answer', async () => {
    const { client, fetchMock } = createClient(Response.json(preview));
    const controller = new AbortController();
    await expect(
      getCustomerErasureImpact(client, scope, { signal: controller.signal })
    ).resolves.toEqual(preview);
    const [url, init] = fetchMock.mock.calls[0]!;
    const parsed = new URL(String(url));
    expect(parsed.pathname).toBe(
      `/api/workspaces/${WORKSPACE_ID}/customer-privacy/${CUSTOMER_ID}/erasure-impact`
    );
    expect(parsed.search).toBe('');
    expect(init).toMatchObject({ method: 'GET', cache: 'no-store' });
    expect(init?.body).toBeUndefined();
    expect(init?.signal).toBeDefined();
  });

  it.each([
    [401, 'unauthorized'],
    [403, 'forbidden'],
    [404, 'not_found'],
  ])('turns a %s refusal into an ApiError carrying the status', async (status, code) => {
    const { client } = createClient(
      Response.json({ error: { code, message: 'Refused.' } }, { status })
    );
    await expect(getCustomerErasureImpact(client, scope)).rejects.toMatchObject({
      name: ApiError.name,
      status,
    });
  });

  it('rejects an answer with extra private fields, claimed erasure support or a settled retention policy', async () => {
    for (const bad of [
      { ...preview, customerName: 'TEST-ONLY' },
      { ...preview, counts: { ...preview.counts, addresses: 1 } },
      { ...preview, execution: 'supported' },
      { ...preview, financialRetentionPolicy: 'resolved' },
      { ...preview, orderHistoryBlocksErasure: false },
    ]) {
      const { client } = createClient(Response.json(bad));
      await expect(getCustomerErasureImpact(client, scope)).rejects.toThrow();
    }
  });
});

describe('actor-bound erasure read transport', () => {
  const expectedMemberId = '11111111-1111-4111-8111-111111111111';
  it('uses strict POST body, no query string and no-store', async () => {
    const { client, fetchMock } = createClient(Response.json(preview));
    await expect(
      getCustomerErasureImpact(client, scope, { expectedMemberId, isCurrent: () => true })
    ).resolves.toEqual(preview);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(new URL(String(url)).pathname).toBe(
      `/api/workspaces/${WORKSPACE_ID}/customer-privacy/${CUSTOMER_ID}/erasure-impact/actor-bound`
    );
    expect(new URL(String(url)).search).toBe('');
    expect(init).toMatchObject({ method: 'POST', cache: 'no-store' });
    expect(JSON.parse(String(init?.body))).toEqual({ expectedMemberId });
  });
  it.each([200, 403])(
    'never reads a retired %s body, preserving only genuine denial status',
    async (status) => {
      let live = true;
      let resolve!: (value: Response) => void;
      const response = Response.json(
        { ...preview, error: { code: 'canary', message: 'private canary' } },
        { status }
      );
      const decode = jest.spyOn(response, 'json');
      const client = createApiClient('http://api.test', {
        fetch: () =>
          new Promise((done) => {
            resolve = done;
          }),
      });
      const pending = getCustomerErasureImpact(client, scope, {
        expectedMemberId,
        isCurrent: () => live,
      });
      live = false;
      resolve(response);
      if (status === 403)
        await expect(pending).rejects.toMatchObject({
          status: 403,
          code: 'unknown_error',
          message: 'Request failed',
        });
      else await expect(pending).rejects.toThrow('retired');
      expect(decode).not.toHaveBeenCalled();
    }
  );
});

it('does not dispatch actor-bound erasure after a native credential lookup retires', async () => {
  let live = true;
  let settle!: (cookie: string) => void;
  const fetchMock = jest.fn(async () => Response.json(preview));
  const client = createApiClient('http://api.test', {
    auth: {
      usesBrowserCookies: false,
      getCookie: () =>
        new Promise((resolve) => {
          settle = resolve;
        }),
    },
    fetch: fetchMock,
  });
  const pending = getCustomerErasureImpact(client, scope, {
    expectedMemberId: '11111111-1111-4111-8111-111111111111',
    isCurrent: () => live,
  });
  live = false;
  settle('synthetic cookie');
  await expect(pending).rejects.toThrow();
  expect(fetchMock).not.toHaveBeenCalled();
});
