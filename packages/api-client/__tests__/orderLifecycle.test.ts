import { IDEMPOTENCY_KEY_HEADER } from '@repo/contracts';

import {
  ApiError,
  approveOrderReturn,
  cancelOrder,
  closeOrderReturn,
  confirmOrder,
  createApiClient,
  deliverOrder,
  packOrder,
  processOrder,
  receiveOrderReturn,
  recordOrderPayment,
  recordOrderRefund,
  rejectOrderReturn,
  requestOrderReturn,
  restockOrderReturn,
  returnOrderToOrigin,
  shipOrder,
  unpackOrder,
} from '../src';
import {
  LEDGER_RESULT,
  LINE_ID,
  ORDER_ID,
  PUBLIC_ORDER,
  WORKSPACE_ID,
} from './utils/orderFixtures';

const SCOPE = { workspaceId: WORKSPACE_ID, orderId: ORDER_ID };
const BASE_PATH = `http://api.test/api/workspaces/${WORKSPACE_ID}/orders/${ORDER_ID}`;

/** Builds a client whose fetch always answers with the given response. */
function createClient(response: Response) {
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
    async () => response
  );
  return { client: createApiClient('http://api.test', { fetch: fetchMock }), fetchMock };
}

/** Builds a failed response in the shared error envelope. */
function errorResponse(status: number, code: string, fields?: Record<string, string>) {
  return Response.json(
    { error: { code, message: 'Refused.', ...(fields && { fields }) } },
    { status }
  );
}

/** The state steps that take no body, each with the path segment it posts to. */
const BODYLESS_STEPS = [
  ['confirmOrder', confirmOrder, 'confirm'],
  ['cancelOrder', cancelOrder, 'cancel'],
  ['processOrder', processOrder, 'process'],
  ['shipOrder', shipOrder, 'ship'],
  ['deliverOrder', deliverOrder, 'deliver'],
  ['returnOrderToOrigin', returnOrderToOrigin, 'return-to-origin'],
  ['requestOrderReturn', requestOrderReturn, 'return/request'],
  ['approveOrderReturn', approveOrderReturn, 'return/approve'],
  ['rejectOrderReturn', rejectOrderReturn, 'return/reject'],
  ['receiveOrderReturn', receiveOrderReturn, 'return/receive'],
  ['closeOrderReturn', closeOrderReturn, 'return/close'],
] as const;

describe.each(BODYLESS_STEPS)('%s', (_name, step, segment) => {
  it(`posts to the ${segment} path with no body and returns the order`, async () => {
    const { client, fetchMock } = createClient(Response.json({ order: PUBLIC_ORDER }));
    const order = await step(client, SCOPE);

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe(`${BASE_PATH}/${segment}`);
    expect(init?.method).toBe('POST');
    expect(init?.body).toBeUndefined();
    expect(order).toMatchObject({ id: ORDER_ID, version: 3 });
  });

  it('throws the API error for a refused step', async () => {
    const { client } = createClient(
      errorResponse(422, 'validation_failed', { status: 'Order cannot move.' })
    );
    const failure = await step(client, SCOPE).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure).toMatchObject({ status: 422, code: 'validation_failed' });
    expect((failure as ApiError).fields).toEqual({ status: 'Order cannot move.' });
  });

  it('rejects a success body that is not an order', async () => {
    const { client } = createClient(Response.json({ ok: true }));
    await expect(step(client, SCOPE)).rejects.toThrow();
  });
});

/** Builds a client whose fetch always rejects, as a dropped connection does. */
function createDroppedClient() {
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(async () => {
    throw new TypeError('Network request failed');
  });
  return { client: createApiClient('http://api.test', { fetch: fetchMock }), fetchMock };
}

describe.each([
  ...BODYLESS_STEPS.map(
    ([name, step]) =>
      [name, (client: ReturnType<typeof createApiClient>) => step(client, SCOPE)] as const
  ),
  ['packOrder', (client: ReturnType<typeof createApiClient>) => packOrder(client, SCOPE, 3)],
  ['unpackOrder', (client: ReturnType<typeof createApiClient>) => unpackOrder(client, SCOPE, 3)],
  [
    'restockOrderReturn',
    (client: ReturnType<typeof createApiClient>) =>
      restockOrderReturn(client, SCOPE, [{ orderItemId: LINE_ID, quantity: 1 }]),
  ],
] as const)('%s is never sent twice by the transport', (_name, send) => {
  it('sends once and rejects with the connection error when the connection drops', async () => {
    const { client, fetchMock } = createDroppedClient();

    await expect(send(client)).rejects.toBeInstanceOf(TypeError);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([500, 502, 503])('sends once and surfaces a %i without retrying', async (status) => {
    const { client, fetchMock } = createClient(errorResponse(status, 'internal_error'));

    await expect(send(client)).rejects.toMatchObject({ status });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('pack and unpack', () => {
  it.each([
    ['packOrder', packOrder, 'pack'],
    ['unpackOrder', unpackOrder, 'unpack'],
  ] as const)('%s sends the expected version in the body', async (_name, step, segment) => {
    const { client, fetchMock } = createClient(Response.json({ order: PUBLIC_ORDER }));
    await step(client, SCOPE, 3);

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe(`${BASE_PATH}/${segment}`);
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('content-type')).toBe('application/json');
    expect(JSON.parse(String(init?.body))).toEqual({ expectedVersion: 3 });
  });

  it('surfaces a stale version as order_version_conflict', async () => {
    const { client } = createClient(errorResponse(409, 'order_version_conflict'));
    await expect(packOrder(client, SCOPE, 2)).rejects.toMatchObject({
      status: 409,
      code: 'order_version_conflict',
    });
  });
});

describe('restockOrderReturn', () => {
  it('posts the inspected lines and returns what was restocked', async () => {
    const restocked = [{ orderItemId: LINE_ID, quantity: 1 }];
    const { client, fetchMock } = createClient(
      Response.json({ order: PUBLIC_ORDER, restocked }, { status: 200 })
    );
    const result = await restockOrderReturn(client, SCOPE, [{ orderItemId: LINE_ID, quantity: 1 }]);

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe(`${BASE_PATH}/return/restock`);
    expect(JSON.parse(String(init?.body))).toEqual({
      lines: [{ orderItemId: LINE_ID, quantity: 1 }],
    });
    expect(result.restocked).toEqual(restocked);
  });

  it('drops any extra key a caller passes on a line', async () => {
    const { client, fetchMock } = createClient(
      Response.json({ order: PUBLIC_ORDER, restocked: [] })
    );
    const line = { orderItemId: LINE_ID, quantity: 1, extra: 'x' } as {
      orderItemId: string;
      quantity: number;
    };
    await restockOrderReturn(client, SCOPE, [line]);
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      lines: [{ orderItemId: LINE_ID, quantity: 1 }],
    });
  });

  it('surfaces a line that conflicts with an earlier restock as idempotency_conflict', async () => {
    const { client } = createClient(errorResponse(409, 'idempotency_conflict'));
    await expect(
      restockOrderReturn(client, SCOPE, [{ orderItemId: LINE_ID, quantity: 2 }])
    ).rejects.toMatchObject({ status: 409, code: 'idempotency_conflict' });
  });
});

describe.each([
  ['recordOrderPayment', recordOrderPayment, 'payments'],
  ['recordOrderRefund', recordOrderRefund, 'refunds'],
] as const)('%s', (_name, record, segment) => {
  const body = { amountMinor: 50000, method: 'upi' as const, reference: 'TEST-ONLY-REF-1' };

  it(`posts to ${segment} with the idempotency key and the entry body`, async () => {
    const { client, fetchMock } = createClient(Response.json(LEDGER_RESULT, { status: 201 }));
    await record(client, SCOPE, body, 'key-1');

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe(`${BASE_PATH}/${segment}`);
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get(IDEMPOTENCY_KEY_HEADER)).toBe('key-1');
    expect(JSON.parse(String(init?.body))).toEqual(body);
  });

  it('marks a 201 as a new entry and returns the ledger position', async () => {
    const { client } = createClient(Response.json(LEDGER_RESULT, { status: 201 }));
    await expect(record(client, SCOPE, body, 'key-1')).resolves.toMatchObject({
      replayed: false,
      ledger: { netMinor: 50000, remainingMinor: 60790 },
    });
  });

  it('marks a 200 as a replay of the first attempt', async () => {
    const { client } = createClient(Response.json(LEDGER_RESULT, { status: 200 }));
    await expect(record(client, SCOPE, body, 'key-1')).resolves.toMatchObject({ replayed: true });
  });

  it('throws the field errors of a refused entry', async () => {
    const { client } = createClient(
      errorResponse(422, 'validation_failed', {
        amountMinor: 'Payment exceeds the remaining amount.',
      })
    );
    await expect(record(client, SCOPE, body, 'key-1')).rejects.toMatchObject({
      status: 422,
      fields: { amountMinor: 'Payment exceeds the remaining amount.' },
    });
  });

  it('throws the API error when the gate is closed', async () => {
    const { client } = createClient(errorResponse(503, 'service_unavailable'));
    await expect(record(client, SCOPE, body, 'key-1')).rejects.toMatchObject({
      status: 503,
      code: 'service_unavailable',
    });
  });

  it('rejects a success body that is not a recorded entry', async () => {
    const { client } = createClient(Response.json({ entry: {} }, { status: 201 }));
    await expect(record(client, SCOPE, body, 'key-1')).rejects.toThrow();
  });
});
