import { IDEMPOTENCY_KEY_HEADER, type CreateManualOrderInput } from '@repo/contracts';

import { ApiError, createApiClient, createOrder } from '../src';
import { PUBLIC_ORDER, WORKSPACE_ID } from './utils/orderFixtures';

const key = 'TEST-ONLY-order-key';
const input: CreateManualOrderInput = {
  customerId: PUBLIC_ORDER.customerId,
  lines: [{ variantId: PUBLIC_ORDER.items[0]!.variantId, quantity: 2, discountMinor: 0 }],
  shippingMinor: 6000,
  shippingAddress: PUBLIC_ORDER.shippingAddress,
};
const order = { ...PUBLIC_ORDER, status: 'new', version: 1 };

/** Builds the actual typed transport around a synthetic, disposable response. */
function setup(fetchMock: jest.Mock<Promise<Response>, [RequestInfo | URL, RequestInit?]>) {
  return createApiClient('http://api.test', { fetch: fetchMock });
}

/** Returns a mock fetch which answers exactly once per call. */
function responseFetch(response: Response) {
  return jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(async () => response);
}

describe('createOrder', () => {
  it('posts only the validated body to the scoped route with idempotency, abort and no-store', async () => {
    const fetchMock = responseFetch(Response.json({ order }, { status: 201 }));
    const signal = new AbortController().signal;
    await expect(
      createOrder(setup(fetchMock), WORKSPACE_ID, input, { idempotencyKey: key, signal })
    ).resolves.toEqual({ order, replayed: false });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(`http://api.test/api/workspaces/${WORKSPACE_ID}/orders`);
    expect(init?.method).toBe('POST');
    expect(init?.signal).toBe(signal);
    expect(init?.cache).toBe('no-store');
    expect(new Headers(init?.headers).get(IDEMPOTENCY_KEY_HEADER)).toBe(key);
    expect(JSON.parse(String(init?.body))).toEqual(input);
  });

  it('marks a replay and accepts the authoritative existing order after its status evolved', async () => {
    const fetchMock = responseFetch(Response.json({ order: PUBLIC_ORDER }, { status: 200 }));
    await expect(
      createOrder(setup(fetchMock), WORKSPACE_ID, input, { idempotencyKey: key })
    ).resolves.toEqual({ order: PUBLIC_ORDER, replayed: true });
  });

  it('does not retry transport failure and preserves the supplied key on a caller retry', async () => {
    const fetchMock = jest
      .fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>()
      .mockRejectedValueOnce(new Error('TEST-ONLY connection lost'))
      .mockResolvedValueOnce(Response.json({ order }, { status: 200 }));
    const client = setup(fetchMock);
    await expect(
      createOrder(client, WORKSPACE_ID, input, { idempotencyKey: key })
    ).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await expect(
      createOrder(client, WORKSPACE_ID, input, { idempotencyKey: key })
    ).resolves.toMatchObject({ replayed: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [, init] of fetchMock.mock.calls) {
      expect(new Headers(init?.headers).get(IDEMPOTENCY_KEY_HEADER)).toBe(key);
      expect(JSON.parse(String(init?.body))).toEqual(input);
    }
  });

  it.each([401, 403, 409, 422, 503])(
    'preserves server error %s without retrying',
    async (status) => {
      const fetchMock = responseFetch(
        Response.json({ error: { code: 'test_error', message: 'TEST-ONLY failure' } }, { status })
      );
      const run = createOrder(setup(fetchMock), WORKSPACE_ID, input, { idempotencyKey: key });
      await expect(run).rejects.toBeInstanceOf(ApiError);
      await expect(run).rejects.toMatchObject({ status, code: 'test_error' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  );

  it('rejects an unexpected success status or private or malformed response', async () => {
    const responses = [
      Response.json({ order }, { status: 202 }),
      Response.json({ order: { ...order, requestHash: 'TEST-ONLY' } }, { status: 201 }),
      Response.json({ order: { id: order.id } }, { status: 200 }),
      Response.json({ order, internal: 'TEST-ONLY' }, { status: 201 }),
    ];
    for (const response of responses) {
      const fetchMock = responseFetch(response);
      await expect(
        createOrder(setup(fetchMock), WORKSPACE_ID, input, { idempotencyKey: key })
      ).rejects.toThrow();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });

  it('rejects client-owned totals, invalid address and absent or invalid keys before a network call', async () => {
    const fetchMock = responseFetch(Response.json({ order }, { status: 201 }));
    const client = setup(fetchMock);
    const withTotal = { ...input, totalMinor: 1 };
    const invalidAddress = {
      ...input,
      shippingAddress: { ...PUBLIC_ORDER.shippingAddress, phone: 'invalid' },
    };
    await expect(
      createOrder(client, WORKSPACE_ID, withTotal, { idempotencyKey: key })
    ).rejects.toThrow();
    await expect(
      createOrder(client, WORKSPACE_ID, invalidAddress, { idempotencyKey: key })
    ).rejects.toThrow();
    await expect(
      createOrder(client, WORKSPACE_ID, input, { idempotencyKey: '' })
    ).rejects.toThrow();
    await expect(
      createOrder(client, WORKSPACE_ID, input, { idempotencyKey: 'with spaces' })
    ).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
