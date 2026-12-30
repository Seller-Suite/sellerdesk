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
