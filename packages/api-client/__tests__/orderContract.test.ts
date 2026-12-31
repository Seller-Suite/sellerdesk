import {
  ORDER_CONTRACT_ACCEPT_VALUE,
  ORDER_CONTRACT_V2_MEDIA_TYPE,
  ORDER_CONTRACT_VERSIONS,
  resolveOrderContractVersion,
  toLegacyOrderDetail,
  toLegacyPublicOrder,
  type PublicOrder,
} from '@repo/contracts';

import {
  ApiError,
  confirmOrder,
  createApiClient,
  createOrder,
  getOrder,
  getOrderDetail,
  listOrders,
  listWorkspaces,
} from '../src';
import { restockOrderReturn, shipOrder } from '../src/orderLifecycle';
import { ORDER_ID, PUBLIC_ORDER, WORKSPACE_ID } from './utils/orderFixtures';

const PICKUP: PublicOrder = {
  ...PUBLIC_ORDER,
  fulfilmentMethod: 'pickup',
  shippingAddress: null,
} as PublicOrder;
const COURIER = PUBLIC_ORDER as PublicOrder;
const payment = { paidMinor: 0, refundedMinor: 0, netPaidMinor: 0, remainingMinor: 110790 };
const scope = { workspaceId: WORKSPACE_ID, orderId: ORDER_ID };
const RESTOCKED = [{ orderItemId: '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f', quantity: 1 }];

/** What an old server (before fulfilment methods) returned: the order without the method field. */
function oldShape<T extends object>(order: T) {
  const { fulfilmentMethod: _method, ...rest } = order as T & { fulfilmentMethod?: unknown };
  return rest;
}

/** A fetch that records every request and answers from the given handler. */
function recordingFetch(answer: (request: Request) => Response | Promise<Response>) {
  const requests: Request[] = [];
  const fetchImplementation = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push(request);
    return answer(request);
  });
  return { requests, fetch: fetchImplementation as unknown as typeof fetch };
}

describe('the typed client names the order contract it understands', () => {
  it('sends the v2 Accept on every order endpoint and nothing on other paths', async () => {
    const { requests, fetch } = recordingFetch(() =>
      Response.json({ order: { ...COURIER, payment } })
    );
    const client = createApiClient('http://api.test', { fetch });
    await getOrder(client, WORKSPACE_ID, ORDER_ID);
    await getOrderDetail(client, scope);
    await listWorkspaces(client).catch(() => undefined);
    const accepts = requests.map((request) => request.headers.get('accept'));
    expect(accepts[0]).toContain(ORDER_CONTRACT_V2_MEDIA_TYPE);
    expect(accepts[1]).toContain(ORDER_CONTRACT_V2_MEDIA_TYPE);
    expect(accepts[2]).toBeNull();
  });

  it('keeps an Accept the caller set, and still adds it behind the session transport', async () => {
    const { requests, fetch } = recordingFetch(() =>
      Response.json({ order: { ...COURIER, payment } })
    );
    const authed = createApiClient('http://api.test', {
      fetch,
      auth: { usesBrowserCookies: false, getCookie: () => 'session=abc' },
    });
    await getOrder(authed, WORKSPACE_ID, ORDER_ID);
    expect(requests[0]!.headers.get('accept')).toContain(ORDER_CONTRACT_V2_MEDIA_TYPE);
    expect(requests[0]!.headers.get('cookie')).toBe('session=abc');
    const own = createApiClient('http://api.test', { fetch });
    await own.api.workspaces[':workspaceId'].orders[':orderId'].$get(
      { param: scope },
      { headers: { Accept: 'application/json' } }
    );
    expect(requests[1]!.headers.get('accept')).toBe('application/json');
  });

  it('keeps the typed order media contract without forwarding a caller-supplied retired Cookie', async () => {
    const { requests, fetch } = recordingFetch(() =>
      Response.json({ order: { ...COURIER, payment } })
    );
    const client = createApiClient('http://api.test', {
      fetch,
      auth: { usesBrowserCookies: false, getCookie: () => null },
    });
    await client.api.workspaces[':workspaceId'].orders[':orderId'].$get(
      { param: scope },
      { headers: { Cookie: 'retired=TEST-ONLY' } }
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]!.headers.get('accept')).toBe(ORDER_CONTRACT_ACCEPT_VALUE);
    expect(requests[0]!.headers.has('cookie')).toBe(false);
    expect(requests[0]!.cache).toBe('no-store');
  });

  it('uses the global fetch when none is given', async () => {
    const original = globalThis.fetch;
    const calls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(new Request(input, init).headers.get('accept') ?? '');
      return Response.json({ order: { ...COURIER, payment } });
    }) as typeof fetch;
    try {
      await getOrder(createApiClient('http://api.test'), WORKSPACE_ID, ORDER_ID);
    } finally {
      globalThis.fetch = original;
    }
    expect(calls[0]).toContain(ORDER_CONTRACT_V2_MEDIA_TYPE);
  });

  it('sends a courier order without the method field and any other method with it', async () => {
    const { requests, fetch } = recordingFetch(() =>
      Response.json({ order: COURIER }, { status: 201 })
    );
    const client = createApiClient('http://api.test', { fetch });
    const base = {
      customerId: COURIER.customerId,
      lines: [{ variantId: COURIER.items[0]!.variantId, quantity: 1, discountMinor: 0 }],
      shippingMinor: 0,
    };
    const address = COURIER.shippingAddress!;
    await createOrder(
      client,
      WORKSPACE_ID,
      { ...base, shippingAddress: address },
      { idempotencyKey: 'k-1' }
    );
    await createOrder(
      client,
      WORKSPACE_ID,
      { ...base, fulfilmentMethod: 'courier', shippingAddress: address },
      { idempotencyKey: 'k-2' }
    );
    await createOrder(
      client,
      WORKSPACE_ID,
      { ...base, fulfilmentMethod: 'pickup' },
      { idempotencyKey: 'k-3' }
    );
    const bodies = await Promise.all(requests.map((request) => request.json()));
    expect(bodies[0]).not.toHaveProperty('fulfilmentMethod');
    expect(bodies[1]).not.toHaveProperty('fulfilmentMethod');
    expect(bodies[2]).toMatchObject({ fulfilmentMethod: 'pickup' });
    expect(bodies[2]).not.toHaveProperty('shippingAddress');
  });
});

describe('the new client against an old server', () => {
  /** An old server: ignores Accept and answers every order endpoint in the original shape. */
  function oldServer() {
    return recordingFetch((request) => {
      const { pathname } = new URL(request.url);
      if (request.method === 'GET') {
        return Response.json({ order: oldShape({ ...COURIER, payment }) });
      }
      if (pathname.endsWith('/return/restock')) {
        return Response.json({ order: oldShape(COURIER), restocked: RESTOCKED });
      }
      return Response.json(
        { order: oldShape(COURIER) },
        { status: pathname.endsWith('/orders') ? 201 : 200 }
      );
    });
  }

  it('reads every old response as a courier order, with the address intact', async () => {
    const { fetch } = oldServer();
    const client = createApiClient('http://api.test', { fetch });
    for (const order of [
      await getOrder(client, WORKSPACE_ID, ORDER_ID),
      await getOrderDetail(client, scope),
      await confirmOrder(client, scope),
      await shipOrder(client, scope),
      (
        await createOrder(
          client,
          WORKSPACE_ID,
          {
            customerId: COURIER.customerId,
            lines: [{ variantId: COURIER.items[0]!.variantId, quantity: 1, discountMinor: 0 }],
            shippingMinor: 0,
            shippingAddress: COURIER.shippingAddress!,
          },
          { idempotencyKey: 'k-1' }
        )
      ).order,
      (
        await restockOrderReturn(client, scope, [
          { orderItemId: RESTOCKED[0]!.orderItemId, quantity: 1 },
        ])
      ).order,
    ]) {
      expect(order).toMatchObject({
        fulfilmentMethod: 'courier',
        shippingAddress: COURIER.shippingAddress,
      });
    }
  });

  it('surfaces an old server refusing a non-courier create as an error, not a made-up order', async () => {
    const { fetch } = recordingFetch(() =>
      Response.json(
        {
          error: {
            code: 'validation_failed',
            message: 'Check the order details.',
            fields: { _: 'Unrecognized key: "fulfilmentMethod"' },
          },
        },
        { status: 422 }
      )
    );
    const client = createApiClient('http://api.test', { fetch });
    await expect(
      createOrder(
        client,
        WORKSPACE_ID,
        {
          customerId: COURIER.customerId,
          lines: [{ variantId: COURIER.items[0]!.variantId, quantity: 1, discountMinor: 0 }],
          shippingMinor: 0,
          fulfilmentMethod: 'counter',
        },
        { idempotencyKey: 'k-9' }
      )
    ).rejects.toBeInstanceOf(ApiError);
  });

  it('still rejects a payload that is neither contract', async () => {
    const { fetch } = recordingFetch(() =>
      Response.json({ order: { ...oldShape(COURIER), surprise: 1 } })
    );
    await expect(
      getOrder(createApiClient('http://api.test', { fetch }), WORKSPACE_ID, ORDER_ID)
    ).rejects.toThrow();
  });
});

describe('the new client against a server speaking the current contract, composed over HTTP', () => {
  /**
   * A server double built from the shared contract functions the real routes use (the real routes are
   * exercised against real Postgres in apps/api): it reads Accept, answers the new shape to a client that
   * asks for it, the original shape for a courier order otherwise, and 426 for an order it cannot represent.
   */
  function currentServer(order: PublicOrder) {
    return recordingFetch((request) => {
      const wantsNew =
        resolveOrderContractVersion(request.headers.get('accept')) ===
        ORDER_CONTRACT_VERSIONS.FULFILMENT_METHOD;
      const status =
        request.method === 'POST' && new URL(request.url).pathname.endsWith('/orders') ? 201 : 200;
      const isDetail = request.method === 'GET';
      const isRestock = new URL(request.url).pathname.endsWith('/return/restock');
      const extra = isRestock ? { restocked: RESTOCKED } : {};
      if (wantsNew) {
        return Response.json(
          { order: isDetail ? { ...order, payment } : order, ...extra },
          { status }
        );
      }
      const legacy = isDetail
        ? toLegacyOrderDetail({ ...order, payment })
        : toLegacyPublicOrder(order);
      return legacy
        ? Response.json({ order: legacy, ...extra }, { status })
        : Response.json(
            { error: { code: 'client_upgrade_required', message: 'Update the app.' } },
            { status: 426 }
          );
    });
  }

  it('round-trips courier and pickup orders through every order call', async () => {
    for (const order of [COURIER, PICKUP]) {
      const client = createApiClient('http://api.test', { fetch: currentServer(order).fetch });
      expect(await getOrder(client, WORKSPACE_ID, ORDER_ID)).toEqual({ ...order, payment });
      expect(await getOrderDetail(client, scope)).toEqual({ ...order, payment });
      expect(await confirmOrder(client, scope)).toEqual(order);
      expect(await shipOrder(client, scope)).toEqual(order);
      const restocked = await restockOrderReturn(client, scope, [
        { orderItemId: RESTOCKED[0]!.orderItemId, quantity: 1 },
      ]);
      expect(restocked).toEqual({ order, restocked: RESTOCKED });
      const created = await createOrder(
        client,
        WORKSPACE_ID,
        {
          customerId: order.customerId,
          lines: [{ variantId: order.items[0]!.variantId, quantity: 1, discountMinor: 0 }],
          shippingMinor: 0,
          ...(order.fulfilmentMethod === 'pickup'
            ? { fulfilmentMethod: 'pickup' as const }
            : { shippingAddress: order.shippingAddress! }),
        },
        { idempotencyKey: 'k-1' }
      );
      expect(created).toEqual({ order, replayed: false });
    }
  });

  it('shows a refusal, not a made-up order, when a client that asks for the legacy contract meets a pickup order', async () => {
    const { fetch } = currentServer(PICKUP);
    const legacyClient = createApiClient('http://api.test', { fetch });
    const error = await legacyClient.api.workspaces[':workspaceId'].orders[':orderId']
      .$get({ param: scope }, { headers: { Accept: 'application/json' } })
      .then((response) => response.status);
    expect(error).toBe(426);
  });

  it('sends exactly the Accept value the server reads as the new contract', async () => {
    const { requests, fetch } = currentServer(COURIER);
    await getOrder(createApiClient('http://api.test', { fetch }), WORKSPACE_ID, ORDER_ID);
    expect(requests[0]!.headers.get('accept')).toBe(ORDER_CONTRACT_ACCEPT_VALUE);
    expect(resolveOrderContractVersion(requests[0]!.headers.get('accept'))).toBe(2);
  });

  it('lists orders unchanged', async () => {
    const { fetch } = recordingFetch(() => Response.json({ items: [], nextCursor: null }));
    const client = createApiClient('http://api.test', { fetch });
    expect(await listOrders(client, WORKSPACE_ID, { limit: 25 })).toEqual({
      items: [],
      nextCursor: null,
    });
  });
});
