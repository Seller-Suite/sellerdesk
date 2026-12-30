import { ApiError, createApiClient, getOrder, listOrders, searchOrders } from '../src';

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const ORDER = '22222222-2222-4222-8222-222222222222';

/** Creates a fake network transport without contacting an API. */
function setup(response: Response) {
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
    async () => response
  );
  return { client: createApiClient('http://api.test', { fetch: fetchMock }), fetchMock };
}

it('uses workspace path, cursor and exact filters with cancellation signal', async () => {
  const { client, fetchMock } = setup(Response.json({ items: [], nextCursor: 'cursor' }));
  const signal = new AbortController().signal;
  await expect(
    listOrders(client, WORKSPACE, { limit: 25, status: 'new', cursor: 'testCursor' }, { signal })
  ).resolves.toEqual({ items: [], nextCursor: 'cursor' });
  const [raw, init] = fetchMock.mock.calls[0]!;
  const url = new URL(String(raw));
  expect(url.pathname).toBe(`/api/workspaces/${WORKSPACE}/orders`);
  expect(url.searchParams.get('cursor')).toBe('testCursor');
  expect(url.searchParams.get('status')).toBe('new');
  expect(url.searchParams.get('limit')).toBe('25');
  expect(init?.signal).toBe(signal);
});

it('rejects malformed list and detail response bodies', async () => {
  const list = setup(Response.json({ items: [{ secret: 'TEST-ONLY' }], nextCursor: null }));
  await expect(listOrders(list.client, WORKSPACE, { limit: 25 })).rejects.toThrow();
  const detail = setup(Response.json({ order: { id: ORDER } }));
  await expect(getOrder(detail.client, WORKSPACE, ORDER)).rejects.toThrow();
  expect(String(detail.fetchMock.mock.calls[0]![0])).toBe(
    `http://api.test/api/workspaces/${WORKSPACE}/orders/${ORDER}`
  );
});

it('maps a rejected detail response to the existing ApiError', async () => {
  const { client } = setup(
    Response.json({ error: { code: 'not_found', message: 'Not found' } }, { status: 404 })
  );
  const failure = await getOrder(client, WORKSPACE, ORDER).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(ApiError);
  expect(failure).toMatchObject({ status: 404 });
});

it('requires the current public version in the read-only order detail contract', async () => {
  const order = {
    id: ORDER,
    orderNumber: 'ORD-000001',
    customerId: '33333333-3333-4333-8333-333333333333',
    conversationId: null,
    currency: 'INR',
    status: 'new',
    paymentStatus: 'unpaid',
    fulfilmentStatus: 'unfulfilled',
    returnStatus: 'none',
    version: 2,
    fulfilmentMethod: 'courier',
    items: [
      {
        lineId: '44444444-4444-4444-8444-444444444444',
        variantId: '55555555-5555-4555-8555-555555555555',
        productName: 'TEST-ONLY Product',
        variantLabel: null,
        sku: null,
        quantity: 1,
        unitPriceMinor: 10000,
        taxBasisPoints: 0,
        discountMinor: 0,
        grossMinor: 10000,
        netMinor: 10000,
        taxMinor: 0,
        totalMinor: 10000,
      },
    ],
    totals: {
      subtotalMinor: 10000,
      discountMinor: 0,
      taxMinor: 0,
      shippingMinor: 0,
      totalMinor: 10000,
    },
    payment: { paidMinor: 0, refundedMinor: 0, netPaidMinor: 0, remainingMinor: 10000 },
    shippingAddress: {
      recipientName: 'TEST-ONLY Recipient',
      phone: '+12025550101',
      line1: 'TEST-ONLY Address',
      city: 'TEST-ONLY City',
      state: 'TEST',
      postalCode: '00000',
      country: 'US',
    },
    notes: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };
  const valid = setup(Response.json({ order }));
  await expect(getOrder(valid.client, WORKSPACE, ORDER)).resolves.toEqual(order);
  const stale = setup(Response.json({ order: { ...order, version: undefined } }));
  await expect(getOrder(stale.client, WORKSPACE, ORDER)).rejects.toThrow();
});

it('sends private search in a JSON POST body, never URL, with no-store and cancellation', async () => {
  const { client, fetchMock } = setup(Response.json({ items: [], nextCursor: null }));
  const signal = new AbortController().signal;
  const body = { search: '+1 (202) 555-0100', limit: 25, status: 'new' as const };
  await expect(searchOrders(client, WORKSPACE, body, { signal })).resolves.toEqual({
    items: [],
    nextCursor: null,
  });
  const [raw, init] = fetchMock.mock.calls[0]!;
  expect(String(raw)).toBe(`http://api.test/api/workspaces/${WORKSPACE}/orders/search`);
  expect(init?.method).toBe('POST');
  expect(JSON.parse(String(init?.body))).toEqual(body);
  expect(init?.cache).toBe('no-store');
  expect(init?.signal).toBe(signal);
});

it('preserves search pagination and exact filters when no options are supplied', async () => {
  const { client, fetchMock } = setup(Response.json({ items: [], nextCursor: 'next-page' }));
  const body = { search: 'TEST-ONLY item', limit: 10, cursor: 'previous-page' };
  await expect(searchOrders(client, WORKSPACE, body)).resolves.toEqual({
    items: [],
    nextCursor: 'next-page',
  });
  const [raw, init] = fetchMock.mock.calls[0]!;
  expect(new URL(String(raw)).search).toBe('');
  expect(JSON.parse(String(init?.body))).toEqual(body);
  expect(init?.cache).toBe('no-store');
});

it('preserves the API authorization error on private search without returning results', async () => {
  const { client } = setup(
    Response.json({ error: { code: 'forbidden', message: 'Forbidden' } }, { status: 403 })
  );
  const failure = await searchOrders(client, WORKSPACE, { search: 'TEST', limit: 25 }).catch(
    (error: unknown) => error
  );
  expect(failure).toBeInstanceOf(ApiError);
  expect(failure).toMatchObject({ status: 403, code: 'forbidden' });
});

it('rejects malformed successful private search responses', async () => {
  const { client } = setup(Response.json({ items: [{ secret: 'TEST-ONLY' }], nextCursor: null }));
  await expect(searchOrders(client, WORKSPACE, { search: 'TEST', limit: 25 })).rejects.toThrow();
});

it('preserves rejected list errors and rejects detail responses without the order envelope', async () => {
  const list = setup(
    Response.json({ error: { code: 'forbidden', message: 'Forbidden' } }, { status: 403 })
  );
  await expect(listOrders(list.client, WORKSPACE, { limit: 25 })).rejects.toMatchObject({
    status: 403,
    code: 'forbidden',
  });
  const detail = setup(Response.json({ unrelated: 'TEST-ONLY' }));
  await expect(getOrder(detail.client, WORKSPACE, ORDER)).rejects.toThrow();
});
