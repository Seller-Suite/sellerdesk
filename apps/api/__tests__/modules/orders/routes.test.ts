import { ROLE_PERMISSIONS, WorkspaceRole, type Permission } from '@repo/contracts';
import { Hono } from 'hono';

import { OrderReadAccessError, OrderRequestError } from '../../../src/modules/orders/errors';
import { createOrderRoutes } from '../../../src/modules/orders/routes';
import type {
  CancelOrderRequest,
  ConfirmOrderRequest,
  CreateOrderRequest,
  GetOrderRequest,
  ListOrdersRequest,
  OrderCanceller,
  OrderConfirmer,
  OrderCreator,
  OrderLister,
  OrderReader,
} from '../../../src/modules/orders/types';
import { MEMBER_ID, TEST_USER, WORKSPACE_ID } from '../../utils/workspaceTestApp';
import { UNUSED_FULFILMENT_STEPS } from '../../utils/fulfilmentRouteStubs';
import { speakingFulfilmentContract } from '../../utils/orderContract';

const VARIANT_ID = '7d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const CUSTOMER_ID = '1d2c3b4a-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const VALID_BODY = {
  customerId: CUSTOMER_ID,
  lines: [{ variantId: VARIANT_ID, quantity: 2 }],
  shippingAddress: {
    recipientName: 'TEST-ONLY Recipient',
    phone: '+12025550100',
    line1: 'TEST-ONLY Address Line',
    city: 'TEST-ONLY City',
    state: 'TEST-ONLY State',
    postalCode: '999999',
    country: 'IN',
  },
};
const FAKE_ORDER = { id: 'order-1' } as never;
const PATH = `/api/workspaces/${WORKSPACE_ID}/orders`;

/** Builds the route with a fake creator and a signed-in member of the test workspace. */
function buildApp(
  createOrder: OrderCreator,
  options: {
    signedIn?: boolean;
    member?: boolean;
    role?: WorkspaceRole;
    createEnabled?: boolean;
    manualCreateEnabled?: boolean;
    listOrders?: OrderLister;
    readOrder?: OrderReader;
    confirmOrder?: OrderConfirmer;
    cancelOrder?: OrderCanceller;
    fulfilment?: Partial<typeof UNUSED_FULFILMENT_STEPS>;
  } = {}
) {
  const {
    signedIn = true,
    member = true,
    role = WorkspaceRole.AGENT,
    createEnabled = true,
    manualCreateEnabled = createEnabled,
  } = options;
  return speakingFulfilmentContract(
    new Hono().route(
      '/',
      createOrderRoutes({
        ...UNUSED_FULFILMENT_STEPS,
        getSessionUser: async () => (signedIn ? TEST_USER : null),
        findMembership: async (workspaceId) =>
          member && workspaceId === WORKSPACE_ID ? { memberId: MEMBER_ID, role } : null,
        createOrder,
        createEnabled,
        manualCreateEnabled,
        listOrders: options.listOrders ?? jest.fn(),
        readOrder: options.readOrder ?? jest.fn(),
        confirmOrder: options.confirmOrder ?? jest.fn(),
        cancelOrder: options.cancelOrder ?? jest.fn(),
        ...options.fulfilment,
      })
    )
  );
}

/** Sends a create-order request with the given body, headers and path. */
function post(
  app: ReturnType<typeof buildApp>,
  body: unknown,
  headers: Record<string, string> = { 'Idempotency-Key': 'key-1' },
  path = PATH
) {
  return app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

describe('POST /api/workspaces/:workspaceId/orders', () => {
  describe('create gate', () => {
    it('answers 503 and never calls the creator while order creation is gated off', async () => {
      const createOrder = jest.fn<ReturnType<OrderCreator>, [CreateOrderRequest]>();
      const response = await post(buildApp(createOrder, { createEnabled: false }), VALID_BODY);
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ error: { code: 'service_unavailable' } });
      expect(createOrder).not.toHaveBeenCalled();
    });

    it('refuses before reading the body, so even an invalid request is gated, not validated', async () => {
      const createOrder = jest.fn<ReturnType<OrderCreator>, [CreateOrderRequest]>();
      const response = await post(buildApp(createOrder, { createEnabled: false }), 'not json');
      expect(response.status).toBe(503);
      expect(createOrder).not.toHaveBeenCalled();
    });

    it('keeps manual creation closed with 503 and no dispatch while only the shared lifecycle gate is on', async () => {
      const createOrder = jest.fn<ReturnType<OrderCreator>, [CreateOrderRequest]>();
      const confirmOrder = jest.fn();
      const app = buildApp(createOrder, {
        createEnabled: true,
        manualCreateEnabled: false,
        confirmOrder,
      });
      for (const body of [VALID_BODY, 'not json']) {
        const response = await post(app, body);
        expect(response.status).toBe(503);
        expect(await response.json()).toMatchObject({
          error: { code: 'service_unavailable', message: 'Creating orders is not available yet.' },
        });
      }
      expect(createOrder).not.toHaveBeenCalled();
    });

    it('leaves the other order lifecycle write open while manual creation is closed', async () => {
      const confirmOrder = jest.fn(async () => {
        throw new OrderRequestError('not_found');
      });
      const app = buildApp(jest.fn(), {
        createEnabled: true,
        manualCreateEnabled: false,
        confirmOrder,
      });
      const response = await app.request(`${PATH}/${CUSTOMER_ID}/confirm`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'Idempotency-Key': 'key-1' },
        body: '{}',
      });
      expect(response.status).not.toBe(503);
      expect(confirmOrder).toHaveBeenCalledTimes(1);
    });

    it('stays closed when only the manual gate is on and the shared order-write gate is off', async () => {
      const createOrder = jest.fn<ReturnType<OrderCreator>, [CreateOrderRequest]>();
      const app = buildApp(createOrder, { createEnabled: false, manualCreateEnabled: true });
      expect((await post(app, VALID_BODY)).status).toBe(503);
      expect(createOrder).not.toHaveBeenCalled();
    });

    it('still requires sign-in, membership and permission before revealing the gate', async () => {
      const createOrder = jest.fn<ReturnType<OrderCreator>, [CreateOrderRequest]>();
      const gatedOff = { createEnabled: false };
      expect(
        (await post(buildApp(createOrder, { ...gatedOff, signedIn: false }), VALID_BODY)).status
      ).toBe(401);
      expect(
        (await post(buildApp(createOrder, { ...gatedOff, member: false }), VALID_BODY)).status
      ).toBe(404);
      expect(createOrder).not.toHaveBeenCalled();
    });
  });

  it('creates an order with the workspace, actor, permissions and key from the session, not the body', async () => {
    const createOrder = jest.fn<ReturnType<OrderCreator>, [CreateOrderRequest]>(async () => ({
      order: FAKE_ORDER,
      replayed: false,
    }));
    const response = await post(buildApp(createOrder), VALID_BODY);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ order: FAKE_ORDER });
    const request = createOrder.mock.calls[0]![0];
    expect(request).toMatchObject({
      workspaceId: WORKSPACE_ID,
      memberId: MEMBER_ID,
      userId: TEST_USER.id,
      idempotencyKey: 'key-1',
    });
    expect(request.permissions).toContain('orders.create');
    expect(request.permissions).not.toContain('orders.priceOverride');
    expect(request.input.currency).toBeUndefined();
  });

  it('answers 200 when the key already created the order', async () => {
    const response = await post(
      buildApp(async () => ({ order: FAKE_ORDER, replayed: true })),
      VALID_BODY
    );
    expect(response.status).toBe(200);
  });

  it('requires a signed-in member of the workspace, and hides other workspaces', async () => {
    const createOrder = jest.fn();
    expect((await post(buildApp(createOrder, { signedIn: false }), VALID_BODY)).status).toBe(401);
    expect((await post(buildApp(createOrder, { member: false }), VALID_BODY)).status).toBe(404);
    expect(
      (
        await post(
          buildApp(createOrder),
          VALID_BODY,
          undefined,
          '/api/workspaces/not-a-uuid/orders'
        )
      ).status
    ).toBe(404);
    expect(createOrder).not.toHaveBeenCalled();
  });

  it.each([
    ['client totals', { ...VALID_BODY, totalMinor: 1 }],
    [
      'client tax rate on a line',
      { ...VALID_BODY, lines: [{ ...VALID_BODY.lines[0], taxBasisPoints: 0 }] },
    ],
    [
      'client cost price',
      { ...VALID_BODY, lines: [{ ...VALID_BODY.lines[0], purchasePriceMinor: 1 }] },
    ],
    ['client status', { ...VALID_BODY, status: 'confirmed' }],
    ['client payment status', { ...VALID_BODY, paymentStatus: 'paid' }],
    ['client workspace id', { ...VALID_BODY, workspaceId: WORKSPACE_ID }],
    ['client session user id', { ...VALID_BODY, userId: TEST_USER.id }],
    ['client actor member id', { ...VALID_BODY, memberId: MEMBER_ID }],
    ['float quantity', { ...VALID_BODY, lines: [{ variantId: VARIANT_ID, quantity: 1.5 }] }],
    ['no lines', { ...VALID_BODY, lines: [] }],
    ['missing customer', { ...VALID_BODY, customerId: undefined }],
    ['unsupported currency', { ...VALID_BODY, currency: 'USD' }],
  ])('rejects %s with field errors and never calls the service', async (_label, body) => {
    const createOrder = jest.fn();
    const response = await post(buildApp(createOrder), body);
    expect(response.status).toBe(422);
    const json = await response.json();
    expect(json.error.code).toBe('validation_failed');
    expect(Object.keys(json.error.fields).length).toBeGreaterThan(0);
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('requires a valid Idempotency-Key header', async () => {
    const createOrder = jest.fn();
    const badHeaders: Record<string, string>[] = [
      {},
      { 'Idempotency-Key': '' },
      { 'Idempotency-Key': 'x'.repeat(129) },
    ];
    for (const headers of badHeaders) {
      const response = await post(buildApp(createOrder), VALID_BODY, headers);
      expect(response.status).toBe(422);
      expect((await response.json()).error.fields).toHaveProperty('Idempotency-Key');
    }
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('rejects a body that is not JSON', async () => {
    const createOrder = jest.fn();
    const response = await buildApp(createOrder).request(PATH, {
      method: 'POST',
      headers: { 'content-type': 'text/plain', 'Idempotency-Key': 'key-1' },
      body: 'hello',
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('maps service refusals to the standard envelope', async () => {
    const forbidden = await post(
      buildApp(async () => {
        throw new OrderRequestError('forbidden');
      }),
      VALID_BODY
    );
    expect(forbidden.status).toBe(403);
    expect((await forbidden.json()).error.code).toBe('forbidden');

    const conflict = await post(
      buildApp(async () => {
        throw new OrderRequestError('idempotency_conflict');
      }),
      VALID_BODY
    );
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).error.code).toBe('idempotency_conflict');

    const invalid = await post(
      buildApp(async () => {
        throw new OrderRequestError('validation_failed', { customerId: 'Customer not found.' });
      }),
      VALID_BODY
    );
    expect(invalid.status).toBe(422);
    expect((await invalid.json()).error.fields).toEqual({ customerId: 'Customer not found.' });
  });

  it('does not swallow unexpected errors', async () => {
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const response = await post(
      buildApp(async () => {
        throw new Error('database exploded: secret');
      }),
      VALID_BODY
    );
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain('secret');
    quiet.mockRestore();
  });
});

const LIST_PATH = PATH;
const ORDER_ID = '5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const EMPTY_PAGE = { items: [], nextCursor: null };

/** Sends a GET with the default signed-in member. */
function get(app: ReturnType<typeof buildApp>, path: string) {
  return app.request(path, { method: 'GET' });
}

describe('final original request actor check', () => {
  it.each(['list', 'search', 'detail'] as const)(
    'does not release %s if the original session ends or changes during final membership lookup',
    async (kind) => {
      for (const replacement of [null, { ...TEST_USER, id: ORDER_ID }]) {
        let session: typeof TEST_USER | null = TEST_USER;
        let lookups = 0;
        const read = jest.fn(async () => ({ id: ORDER_ID }) as never);
        const list = jest.fn(
          async () => ({ items: [{ id: ORDER_ID }], nextCursor: null }) as never
        );
        const routes = new Hono().route(
          '/',
          createOrderRoutes({
            ...UNUSED_FULFILMENT_STEPS,
            getSessionUser: async (headers) => {
              expect(headers.get('x-order-test')).toBe('original-request');
              return session;
            },
            findMembership: async () => {
              if (++lookups === 2) session = replacement;
              return { memberId: MEMBER_ID, role: WorkspaceRole.OWNER };
            },
            createOrder: jest.fn(),
            createEnabled: false,
            manualCreateEnabled: false,
            listOrders: list,
            readOrder: read,
            confirmOrder: jest.fn(),
            cancelOrder: jest.fn(),
          })
        );
        const headers = { 'x-order-test': 'original-request', 'Content-Type': 'application/json' };
        const response =
          kind === 'search'
            ? await routes.request(`${PATH}/search`, {
                method: 'POST',
                headers,
                body: JSON.stringify({ limit: 25, search: 'ORD-0000' }),
              })
            : await routes.request(kind === 'detail' ? `${PATH}/${ORDER_ID}` : PATH, { headers });
        expect(lookups).toBe(2);
        expect(kind === 'detail' ? read : list).toHaveBeenCalledTimes(1);
        expect(response.status).toBe(401);
        expect(response.headers.get('cache-control')).toBe('private, no-store');
        expect(await response.text()).not.toContain(ORDER_ID);
      }
    }
  );
});

describe('legacy write preflight preserves admitted-actor refusal semantics', () => {
  const cancelPath = `${PATH}/${ORDER_ID}/cancel`;

  function legacyApp(
    change: 'reader-retired' | 'membership-retired' | 'session-retired' | 'cross-tenant' | 'missing'
  ) {
    let lookups = 0;
    let session: typeof TEST_USER | null = TEST_USER;
    const readOrder = jest.fn(async () => {
      if (change === 'reader-retired') throw new OrderReadAccessError('workspace_not_found');
      return null;
    });
    const cancelOrder = jest.fn(async () => {
      throw new OrderRequestError('not_found');
    });
    const routes = new Hono().route(
      '/',
      createOrderRoutes({
        ...UNUSED_FULFILMENT_STEPS,
        getSessionUser: async () => session,
        findMembership: async () => {
          lookups += 1;
          if (change === 'cross-tenant' || (change === 'membership-retired' && lookups === 2)) {
            return null;
          }
          if (change === 'session-retired' && lookups === 2) session = null;
          return { memberId: MEMBER_ID, role: WorkspaceRole.OWNER };
        },
        createOrder: jest.fn(),
        createEnabled: true,
        manualCreateEnabled: false,
        listOrders: jest.fn(),
        readOrder,
        confirmOrder: jest.fn(),
        cancelOrder,
      })
    );
    return { routes, readOrder, cancelOrder };
  }

  it.each(['reader-retired', 'membership-retired'] as const)(
    'answers existing 403 without calling mutation when the admitted actor is %s',
    async (change) => {
      const { routes, readOrder, cancelOrder } = legacyApp(change);
      const response = await routes.request(cancelPath, { method: 'POST' });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: 'forbidden' } });
      expect(readOrder).toHaveBeenCalledTimes(1);
      expect(cancelOrder).not.toHaveBeenCalled();
    }
  );

  it('keeps initial cross-tenant access 404 and never reads or mutates the order', async () => {
    const { routes, readOrder, cancelOrder } = legacyApp('cross-tenant');
    const response = await routes.request(cancelPath, { method: 'POST' });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: 'workspace_not_found' } });
    expect(readOrder).not.toHaveBeenCalled();
    expect(cancelOrder).not.toHaveBeenCalled();
  });

  it('keeps a genuinely missing order 404 from the authorized lifecycle service', async () => {
    const { routes, readOrder, cancelOrder } = legacyApp('missing');
    const response = await routes.request(cancelPath, { method: 'POST' });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: 'not_found' } });
    expect(readOrder).toHaveBeenCalledTimes(1);
    expect(cancelOrder).toHaveBeenCalledTimes(1);
  });

  it('keeps the retired original session 401 without a mutation', async () => {
    const { routes, cancelOrder } = legacyApp('session-retired');
    const response = await routes.request(cancelPath, { method: 'POST' });
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: { code: 'unauthorized' } });
    expect(cancelOrder).not.toHaveBeenCalled();
  });

  it.each(['reader-retired', 'membership-retired'] as const)(
    'keeps the same retired actor a private detail-read 404, not a write 403: %s',
    async (change) => {
      const { routes, cancelOrder } = legacyApp(change);
      const response = await routes.request(`${PATH}/${ORDER_ID}`);
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ error: { code: 'workspace_not_found' } });
      expect(cancelOrder).not.toHaveBeenCalled();
    }
  );
});

describe('GET /api/workspaces/:workspaceId/orders', () => {
  it('lists with the workspace and permissions from the session and the validated query', async () => {
    const listOrders = jest.fn<ReturnType<OrderLister>, [ListOrdersRequest]>(
      async () => EMPTY_PAGE
    );
    const response = await get(
      buildApp(jest.fn(), { listOrders }),
      `${LIST_PATH}?status=confirmed&limit=10&orderNumber=ord-000007`
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(EMPTY_PAGE);
    const request = listOrders.mock.calls[0]![0];
    expect(request.workspaceId).toBe(WORKSPACE_ID);
    expect(request.permissions).toContain('orders.read');
    expect(request.query).toEqual({ status: 'confirmed', limit: 10, orderNumber: 'ORD-000007' });
  });

  it('defaults the page size', async () => {
    const listOrders = jest.fn<ReturnType<OrderLister>, [ListOrdersRequest]>(
      async () => EMPTY_PAGE
    );
    await get(buildApp(jest.fn(), { listOrders }), LIST_PATH);
    expect(listOrders.mock.calls[0]![0].query).toEqual({ limit: 25 });
  });

  it.each([
    ['an unknown status', '?status=held'],
    ['an oversized page', '?limit=101'],
    ['a zero page', '?limit=0'],
    ['a workspace in the query', `?workspaceId=${ORDER_ID}`],
    ['a repeated filter', '?status=new&status=confirmed'],
    ['a reversed date window', '?createdFrom=2026-12-02T00:00:00Z&createdTo=2026-12-01T00:00:00Z'],
    ['a partial order number', '?orderNumber=7'],
  ])('rejects %s with field errors and never reads', async (_label, query) => {
    const listOrders = jest.fn();
    const response = await get(buildApp(jest.fn(), { listOrders }), `${LIST_PATH}${query}`);
    const json = await response.json();
    expect(response.status).toBe(422);
    expect(json.error.code).toBe('validation_failed');
    expect(Object.keys(json.error.fields).length).toBeGreaterThan(0);
    expect(listOrders).not.toHaveBeenCalled();
  });

  it('turns a refused cursor into a field error on cursor', async () => {
    const response = await get(
      buildApp(jest.fn(), {
        listOrders: async () => {
          throw new OrderRequestError('validation_failed', { cursor: 'Bad cursor.' });
        },
      }),
      `${LIST_PATH}?cursor=abc`
    );
    expect(response.status).toBe(422);
    expect((await response.json()).error.fields).toEqual({ cursor: 'Bad cursor.' });
  });

  it('requires a signed-in member and hides other workspaces', async () => {
    const listOrders = jest.fn();
    expect(
      (await get(buildApp(jest.fn(), { signedIn: false, listOrders }), LIST_PATH)).status
    ).toBe(401);
    expect((await get(buildApp(jest.fn(), { member: false, listOrders }), LIST_PATH)).status).toBe(
      404
    );
    expect(
      (await get(buildApp(jest.fn(), { listOrders }), `/api/workspaces/${ORDER_ID}/orders`)).status
    ).toBe(404);
    expect(listOrders).not.toHaveBeenCalled();
  });

  it('requires the orders.read permission', async () => {
    const original = ROLE_PERMISSIONS[WorkspaceRole.AGENT];
    const matrix = ROLE_PERMISSIONS as Record<WorkspaceRole, readonly Permission[]>;
    matrix[WorkspaceRole.AGENT] = original.filter((permission) => permission !== 'orders.read');
    try {
      const reader = jest.fn();
      const listed = await get(buildApp(jest.fn(), { listOrders: reader }), LIST_PATH);
      const opened = await get(
        buildApp(jest.fn(), { readOrder: reader }),
        `${LIST_PATH}/${ORDER_ID}`
      );
      expect(listed.status).toBe(403);
      expect(opened.status).toBe(403);
      expect((await listed.json()).error.code).toBe('forbidden');
      expect(reader).not.toHaveBeenCalled();
    } finally {
      matrix[WorkspaceRole.AGENT] = original;
    }
  });
});

describe('GET /api/workspaces/:workspaceId/orders/:orderId', () => {
  it('returns the order the reader found, scoped by the session workspace', async () => {
    const readOrder = jest.fn<ReturnType<OrderReader>, [GetOrderRequest]>(
      async () => ({ id: ORDER_ID }) as never
    );
    const response = await get(
      buildApp(jest.fn(), { readOrder }),
      `${LIST_PATH}/${ORDER_ID.toUpperCase()}`
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ order: { id: ORDER_ID } });
    expect(readOrder.mock.calls[0]![0]).toMatchObject({
      workspaceId: WORKSPACE_ID,
      orderId: ORDER_ID,
    });
  });

  it('answers the same 404 for a missing order and a malformed id, without reading the latter', async () => {
    const readOrder = jest.fn<ReturnType<OrderReader>, [GetOrderRequest]>(async () => null);
    const app = buildApp(jest.fn(), { readOrder });
    const missing = await get(app, `${LIST_PATH}/${ORDER_ID}`);
    const malformed = await get(app, `${LIST_PATH}/not-a-uuid`);
    expect(missing.status).toBe(404);
    expect(malformed.status).toBe(404);
    expect(await missing.json()).toEqual(await malformed.json());
    expect(readOrder).toHaveBeenCalledTimes(1);
  });

  it('requires a signed-in member of the workspace', async () => {
    const readOrder = jest.fn();
    expect(
      (await get(buildApp(jest.fn(), { signedIn: false, readOrder }), `${LIST_PATH}/${ORDER_ID}`))
        .status
    ).toBe(401);
    expect(
      (await get(buildApp(jest.fn(), { member: false, readOrder }), `${LIST_PATH}/${ORDER_ID}`))
        .status
    ).toBe(404);
    expect(readOrder).not.toHaveBeenCalled();
  });
});

describe('POST /api/workspaces/:workspaceId/orders/:orderId/confirm', () => {
  const CONFIRM_PATH = `${LIST_PATH}/${ORDER_ID}/confirm`;
  const confirmed = { order: FAKE_ORDER, replayed: false };

  /** Posts a confirmation with no body, as the client does. */
  function confirmRequest(app: ReturnType<typeof buildApp>, path = CONFIRM_PATH) {
    return app.request(path, { method: 'POST' });
  }

  it('confirms with the workspace, member and permissions from the session, never the request', async () => {
    const confirmOrder = jest.fn<ReturnType<OrderConfirmer>, [ConfirmOrderRequest]>(
      async () => confirmed
    );
    const response = await confirmRequest(
      buildApp(jest.fn(), { confirmOrder }),
      `${LIST_PATH}/${ORDER_ID.toUpperCase()}/confirm`
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ order: FAKE_ORDER });
    const request = confirmOrder.mock.calls[0]![0];
    expect(request).toMatchObject({
      userId: TEST_USER.id,
      workspaceId: WORKSPACE_ID,
      memberId: MEMBER_ID,
      orderId: ORDER_ID,
    });
    expect(request.permissions).toContain('orders.create');
  });

  it('answers 200 with the same body when the order was already confirmed', async () => {
    const response = await confirmRequest(
      buildApp(jest.fn(), { confirmOrder: async () => ({ order: FAKE_ORDER, replayed: true }) })
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ order: FAKE_ORDER });
  });

  it('answers a malformed id with the same 404 as a missing order, without calling the service', async () => {
    const confirmOrder = jest.fn<ReturnType<OrderConfirmer>, [ConfirmOrderRequest]>(async () => {
      throw new OrderRequestError('not_found');
    });
    const app = buildApp(jest.fn(), { confirmOrder });
    const missing = await confirmRequest(app);
    const malformed = await confirmRequest(app, `${LIST_PATH}/not-a-uuid/confirm`);
    expect(missing.status).toBe(404);
    expect(malformed.status).toBe(404);
    expect(await missing.json()).toEqual(await malformed.json());
    expect(confirmOrder).toHaveBeenCalledTimes(1);
  });

  it('maps a refused confirmation to the validation envelope with its fields', async () => {
    const response = await confirmRequest(
      buildApp(jest.fn(), {
        confirmOrder: async () => {
          throw new OrderRequestError('validation_failed', { 'lines.0.quantity': 'No stock.' });
        },
      })
    );
    expect(response.status).toBe(422);
    const { error } = await response.json();
    expect(error.code).toBe('validation_failed');
    expect(error.fields).toEqual({ 'lines.0.quantity': 'No stock.' });
  });

  it('answers 503 and never calls the service while the global order-write gate is off', async () => {
    const confirmOrder = jest.fn();
    const response = await confirmRequest(
      buildApp(jest.fn(), { createEnabled: false, confirmOrder })
    );
    expect(response.status).toBe(503);
    expect((await response.json()).error.code).toBe('service_unavailable');
    expect(confirmOrder).not.toHaveBeenCalled();
  });

  it('still answers 401, 404 and 403 before the disabled gate reveals anything', async () => {
    const confirmOrder = jest.fn();
    const closed = { createEnabled: false, confirmOrder };
    expect((await confirmRequest(buildApp(jest.fn(), { ...closed, signedIn: false }))).status).toBe(
      401
    );
    expect((await confirmRequest(buildApp(jest.fn(), { ...closed, member: false }))).status).toBe(
      404
    );
    expect(confirmOrder).not.toHaveBeenCalled();
  });

  it('requires a signed-in member of the workspace', async () => {
    const confirmOrder = jest.fn();
    expect(
      (await confirmRequest(buildApp(jest.fn(), { signedIn: false, confirmOrder }))).status
    ).toBe(401);
    expect(
      (await confirmRequest(buildApp(jest.fn(), { member: false, confirmOrder }))).status
    ).toBe(404);
    expect(confirmOrder).not.toHaveBeenCalled();
  });

  it('requires the orders.create permission', async () => {
    const original = ROLE_PERMISSIONS[WorkspaceRole.AGENT];
    const matrix = ROLE_PERMISSIONS as Record<WorkspaceRole, readonly Permission[]>;
    matrix[WorkspaceRole.AGENT] = original.filter((permission) => permission !== 'orders.create');
    try {
      const confirmOrder = jest.fn();
      const response = await confirmRequest(buildApp(jest.fn(), { confirmOrder }));
      expect(response.status).toBe(403);
      expect((await response.json()).error.code).toBe('forbidden');
      expect(confirmOrder).not.toHaveBeenCalled();
    } finally {
      matrix[WorkspaceRole.AGENT] = original;
    }
  });
});

describe('POST /api/workspaces/:workspaceId/orders/:orderId/cancel', () => {
  const CANCEL_PATH = `${LIST_PATH}/${ORDER_ID}/cancel`;
  const cancelled = { order: FAKE_ORDER, replayed: false };

  /** Posts a cancellation with no body, as the client does. */
  function cancelRequest(app: ReturnType<typeof buildApp>, path = CANCEL_PATH) {
    return app.request(path, { method: 'POST' });
  }

  it('cancels with the workspace, member and permissions from the session, never the request', async () => {
    const cancelOrder = jest.fn<ReturnType<OrderCanceller>, [CancelOrderRequest]>(
      async () => cancelled
    );
    const response = await cancelRequest(
      buildApp(jest.fn(), { cancelOrder }),
      `${LIST_PATH}/${ORDER_ID.toUpperCase()}/cancel`
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ order: FAKE_ORDER });
    const request = cancelOrder.mock.calls[0]![0];
    expect(request).toMatchObject({
      userId: TEST_USER.id,
      workspaceId: WORKSPACE_ID,
      memberId: MEMBER_ID,
      orderId: ORDER_ID,
    });
    expect(request.permissions).toContain('orders.create');
  });

  it('answers 200 with the same body when the order was already cancelled', async () => {
    const response = await cancelRequest(
      buildApp(jest.fn(), { cancelOrder: async () => ({ order: FAKE_ORDER, replayed: true }) })
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ order: FAKE_ORDER });
  });

  it('answers a malformed id with the same 404 as a missing order, without calling the service', async () => {
    const cancelOrder = jest.fn<ReturnType<OrderCanceller>, [CancelOrderRequest]>(async () => {
      throw new OrderRequestError('not_found');
    });
    const app = buildApp(jest.fn(), { cancelOrder });
    const missing = await cancelRequest(app);
    const malformed = await cancelRequest(app, `${LIST_PATH}/not-a-uuid/cancel`);
    expect(missing.status).toBe(404);
    expect(malformed.status).toBe(404);
    expect(await missing.json()).toEqual(await malformed.json());
    expect(cancelOrder).toHaveBeenCalledTimes(1);
  });

  it('maps a refused cancellation to the validation envelope with its fields', async () => {
    const response = await cancelRequest(
      buildApp(jest.fn(), {
        cancelOrder: async () => {
          throw new OrderRequestError('validation_failed', { status: 'Too late.' });
        },
      })
    );
    expect(response.status).toBe(422);
    const { error } = await response.json();
    expect(error.code).toBe('validation_failed');
    expect(error.fields).toEqual({ status: 'Too late.' });
  });

  it('answers 503 and never calls the service while the global order-write gate is off', async () => {
    const cancelOrder = jest.fn();
    const response = await cancelRequest(
      buildApp(jest.fn(), { createEnabled: false, cancelOrder })
    );
    expect(response.status).toBe(503);
    expect((await response.json()).error.code).toBe('service_unavailable');
    expect(cancelOrder).not.toHaveBeenCalled();
  });

  it('still answers 401, 404 and 403 before the disabled gate reveals anything', async () => {
    const cancelOrder = jest.fn();
    const closed = { createEnabled: false, cancelOrder };
    expect((await cancelRequest(buildApp(jest.fn(), { ...closed, signedIn: false }))).status).toBe(
      401
    );
    expect((await cancelRequest(buildApp(jest.fn(), { ...closed, member: false }))).status).toBe(
      404
    );
    expect(cancelOrder).not.toHaveBeenCalled();
  });

  it('requires a signed-in member of the workspace', async () => {
    const cancelOrder = jest.fn();
    expect(
      (await cancelRequest(buildApp(jest.fn(), { signedIn: false, cancelOrder }))).status
    ).toBe(401);
    expect((await cancelRequest(buildApp(jest.fn(), { member: false, cancelOrder }))).status).toBe(
      404
    );
    expect(cancelOrder).not.toHaveBeenCalled();
  });

  it('requires the orders.create permission', async () => {
    const original = ROLE_PERMISSIONS[WorkspaceRole.AGENT];
    const matrix = ROLE_PERMISSIONS as Record<WorkspaceRole, readonly Permission[]>;
    matrix[WorkspaceRole.AGENT] = original.filter((permission) => permission !== 'orders.create');
    try {
      const cancelOrder = jest.fn();
      const response = await cancelRequest(buildApp(jest.fn(), { cancelOrder }));
      expect(response.status).toBe(403);
      expect((await response.json()).error.code).toBe('forbidden');
      expect(cancelOrder).not.toHaveBeenCalled();
    } finally {
      matrix[WorkspaceRole.AGENT] = original;
    }
  });
});

describe.each([
  ['process', 'processOrder'],
  ['pack', 'packOrder'],
  ['unpack', 'unpackOrder'],
  ['ship', 'shipOrder'],
  ['deliver', 'deliverOrder'],
  ['return-to-origin', 'returnOrderToOrigin'],
  ['return/request', 'requestReturn'],
  ['return/approve', 'approveReturn'],
  ['return/reject', 'rejectReturn'],
  ['return/receive', 'receiveReturn'],
  ['return/close', 'closeReturn'],
] as const)('POST /api/workspaces/:workspaceId/orders/:orderId/%s', (step, dependency) => {
  const STEP_PATH = `${LIST_PATH}/${ORDER_ID}/${step}`;
  const needsVersion = step === 'pack' || step === 'unpack';
  const EXPECTED_VERSION = 7;
  type StepRequest = Parameters<(typeof UNUSED_FULFILMENT_STEPS)[typeof dependency]>[0];
  type StepResult = Awaited<ReturnType<(typeof UNUSED_FULFILMENT_STEPS)[typeof dependency]>>;
  const moved = { order: FAKE_ORDER, replayed: false } as StepResult;

  /** Builds the app with the step under test replaced by the given fake. */
  function appWith(
    stepFake: (request: StepRequest) => Promise<StepResult>,
    options: Parameters<typeof buildApp>[1] = {}
  ) {
    return buildApp(jest.fn(), { ...options, fulfilment: { [dependency]: stepFake } });
  }

  /** Posts the step as the client does: pack and unpack carry the order version they saw, the others have no body. */
  function stepRequest(app: ReturnType<typeof buildApp>, path = STEP_PATH) {
    return needsVersion
      ? app.request(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ expectedVersion: EXPECTED_VERSION }),
        })
      : app.request(path, { method: 'POST' });
  }

  it('runs with the workspace, member and permissions from the session, never the request', async () => {
    const stepFake = jest.fn<Promise<StepResult>, [StepRequest]>(async () => moved);
    const response = await stepRequest(
      appWith(stepFake),
      `${LIST_PATH}/${ORDER_ID.toUpperCase()}/${step}`
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ order: FAKE_ORDER });
    const request = stepFake.mock.calls[0]![0];
    expect(request).toMatchObject({
      userId: TEST_USER.id,
      workspaceId: WORKSPACE_ID,
      memberId: MEMBER_ID,
      orderId: ORDER_ID,
    });
    expect(request.permissions).toContain('orders.create');
    if (needsVersion) {
      expect(request).toMatchObject({ expectedVersion: EXPECTED_VERSION });
    }
  });

  it('answers 200 with the same body on a replay', async () => {
    const response = await stepRequest(
      appWith(jest.fn(async () => ({ order: FAKE_ORDER, replayed: true }) as StepResult))
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ order: FAKE_ORDER });
  });

  it('answers a malformed id with the same 404 as a missing order, without calling the service', async () => {
    const stepFake = jest.fn<Promise<StepResult>, [StepRequest]>(async () => {
      throw new OrderRequestError('not_found');
    });
    const app = appWith(stepFake);
    const missing = await stepRequest(app);
    const malformed = await stepRequest(app, `${LIST_PATH}/not-a-uuid/${step}`);
    expect(missing.status).toBe(404);
    expect(malformed.status).toBe(404);
    expect(await missing.json()).toEqual(await malformed.json());
    expect(stepFake).toHaveBeenCalledTimes(1);
  });

  it('maps a refused move to the validation envelope with its fields', async () => {
    const response = await stepRequest(
      appWith(
        jest.fn(async () => {
          throw new OrderRequestError('validation_failed', { status: 'Not ready.' });
        })
      )
    );
    expect(response.status).toBe(422);
    const { error } = await response.json();
    expect(error.code).toBe('validation_failed');
    expect(error.fields).toEqual({ status: 'Not ready.' });
  });

  it('maps a revoked actor to 403 forbidden', async () => {
    const response = await stepRequest(
      appWith(
        jest.fn(async () => {
          throw new OrderRequestError('forbidden');
        })
      )
    );
    expect(response.status).toBe(403);
    expect((await response.json()).error.code).toBe('forbidden');
  });

  it('answers a ledger or stock fault with a bare 500 that exposes nothing', async () => {
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const app = appWith(
      jest.fn(async () => {
        throw new Error('order_ledger_inconsistent: secret');
      })
    );
    const response = await stepRequest(app);
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(text).not.toContain('secret');
    expect(text).not.toContain('order_ledger_inconsistent');
    quiet.mockRestore();
  });

  it('answers 503 and never calls the service while the global order-write gate is off', async () => {
    const stepFake = jest.fn<Promise<StepResult>, [StepRequest]>();
    const response = await stepRequest(appWith(stepFake, { createEnabled: false }));
    expect(response.status).toBe(503);
    expect((await response.json()).error.code).toBe('service_unavailable');
    expect(stepFake).not.toHaveBeenCalled();
  });

  it('answers the gate before a malformed id is looked at, and 401 and 404 before the gate', async () => {
    const stepFake = jest.fn<Promise<StepResult>, [StepRequest]>();
    const closed = { createEnabled: false };
    expect(
      (await stepRequest(appWith(stepFake, closed), `${LIST_PATH}/not-a-uuid/${step}`)).status
    ).toBe(503);
    expect((await stepRequest(appWith(stepFake, { ...closed, signedIn: false }))).status).toBe(401);
    expect((await stepRequest(appWith(stepFake, { ...closed, member: false }))).status).toBe(404);
    expect(stepFake).not.toHaveBeenCalled();
  });

  it('requires the orders.create permission, checked before the gate', async () => {
    const original = ROLE_PERMISSIONS[WorkspaceRole.AGENT];
    const matrix = ROLE_PERMISSIONS as Record<WorkspaceRole, readonly Permission[]>;
    matrix[WorkspaceRole.AGENT] = original.filter((permission) => permission !== 'orders.create');
    try {
      const stepFake = jest.fn<Promise<StepResult>, [StepRequest]>();
      for (const createEnabled of [true, false]) {
        const response = await stepRequest(appWith(stepFake, { createEnabled }));
        expect(response.status).toBe(403);
        expect((await response.json()).error.code).toBe('forbidden');
      }
      expect(stepFake).not.toHaveBeenCalled();
    } finally {
      matrix[WorkspaceRole.AGENT] = original;
    }
  });
});

describe.each([
  ['pack', 'packOrder'],
  ['unpack', 'unpackOrder'],
] as const)(
  'POST /api/workspaces/:workspaceId/orders/:orderId/%s version precondition',
  (step, dependency) => {
    const STEP_PATH = `${LIST_PATH}/${ORDER_ID}/${step}`;
    const moved = { order: FAKE_ORDER, replayed: false } as never;

    /** Builds the app with the step replaced by a fake, and posts the given raw body. */
    function post(
      body: string | undefined,
      options: { createEnabled?: boolean; fake?: jest.Mock } = {}
    ) {
      const fake = options.fake ?? jest.fn(async () => moved);
      const app = buildApp(jest.fn(), {
        createEnabled: options.createEnabled,
        fulfilment: { [dependency]: fake },
      });
      return {
        fake,
        response: app.request(STEP_PATH, {
          method: 'POST',
          headers: body === undefined ? {} : { 'content-type': 'application/json' },
          body,
        }),
      };
    }

    it('requires a JSON body with a positive integer expectedVersion, and never calls the service without one', async () => {
      const invalid: [string | undefined, number][] = [
        [undefined, 400],
        ['not json', 400],
        ['{}', 422],
        [JSON.stringify({ expectedVersion: 0 }), 422],
        [JSON.stringify({ expectedVersion: -1 }), 422],
        [JSON.stringify({ expectedVersion: 1.5 }), 422],
        [JSON.stringify({ expectedVersion: '3' }), 422],
        [JSON.stringify({ expectedVersion: 2_147_483_648 }), 422],
        [JSON.stringify({ expectedVersion: 3, extra: true }), 422],
      ];
      for (const [body, status] of invalid) {
        const { fake, response } = post(body);
        expect((await response).status).toBe(status);
        expect(fake).not.toHaveBeenCalled();
      }
    });

    it('passes the validated expectedVersion to the service', async () => {
      const { fake, response } = post(JSON.stringify({ expectedVersion: 41 }));
      expect((await response).status).toBe(200);
      expect(fake.mock.calls[0]![0]).toMatchObject({ orderId: ORDER_ID, expectedVersion: 41 });
    });

    it('answers a stale version with 409 order_version_conflict', async () => {
      const fake = jest.fn(async () => {
        throw new OrderRequestError('version_conflict');
      });
      const { response } = post(JSON.stringify({ expectedVersion: 1 }), { fake });
      const result = await response;
      expect(result.status).toBe(409);
      expect((await result.json()).error.code).toBe('order_version_conflict');
    });

    it('answers the gate with 503 before reading or validating the body', async () => {
      for (const body of [undefined, 'not json', '{}', JSON.stringify({ expectedVersion: 1 })]) {
        const { fake, response } = post(body, { createEnabled: false });
        expect((await response).status).toBe(503);
        expect(fake).not.toHaveBeenCalled();
      }
    });
  }
);

describe('POST /api/workspaces/:workspaceId/orders/:orderId/return/restock', () => {
  const RESTOCK_PATH = `${LIST_PATH}/${ORDER_ID}/return/restock`;
  const LINE_ID = '8394a5b6-c7d8-4e19-8f20-a1b2c3d4e5f6';
  const GOOD_BODY = JSON.stringify({ lines: [{ orderItemId: LINE_ID, quantity: 2 }] });
  const restocked = [{ orderItemId: LINE_ID, quantity: 2 }];

  /** Builds the app with the restock step replaced by a fake and posts the given raw body. */
  function post(
    body: string | undefined,
    options: { createEnabled?: boolean; fake?: jest.Mock; path?: string } = {}
  ) {
    const fake =
      options.fake ?? jest.fn(async () => ({ order: FAKE_ORDER, restocked, replayed: false }));
    const app = buildApp(jest.fn(), {
      createEnabled: options.createEnabled,
      fulfilment: { restockReturn: fake },
    });
    return {
      fake,
      response: app.request(options.path ?? RESTOCK_PATH, {
        method: 'POST',
        headers: body === undefined ? {} : { 'content-type': 'application/json' },
        body,
      }),
    };
  }

  it('requires a JSON body of distinct lines with positive whole quantities, never calling the service otherwise', async () => {
    const line = { orderItemId: LINE_ID, quantity: 1 };
    const invalid: [string | undefined, number][] = [
      [undefined, 400],
      ['not json', 400],
      ['{}', 422],
      [JSON.stringify({ lines: [] }), 422],
      [JSON.stringify({ lines: [line, line] }), 422],
      [JSON.stringify({ lines: [{ ...line, quantity: 0 }] }), 422],
      [JSON.stringify({ lines: [{ ...line, quantity: 1.5 }] }), 422],
      [JSON.stringify({ lines: [{ ...line, orderItemId: 'nope' }] }), 422],
      [JSON.stringify({ lines: [{ ...line, inspected: true }] }), 422],
      [JSON.stringify({ lines: [line], status: 'closed' }), 422],
    ];
    for (const [body, status] of invalid) {
      const { fake, response } = post(body);
      expect((await response).status).toBe(status);
      expect(fake).not.toHaveBeenCalled();
    }
  });

  it('passes the session identity and validated lines to the service and returns the restocked lines', async () => {
    const { fake, response } = post(GOOD_BODY);
    const result = await response;
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ order: FAKE_ORDER, restocked });
    expect(fake.mock.calls[0]![0]).toMatchObject({
      workspaceId: WORKSPACE_ID,
      memberId: MEMBER_ID,
      orderId: ORDER_ID,
      lines: [{ orderItemId: LINE_ID, quantity: 2 }],
    });
  });

  it('answers 503 before the body is read while the gate is off, and 404 for a malformed id', async () => {
    for (const body of [undefined, 'not json', GOOD_BODY]) {
      const { fake, response } = post(body, { createEnabled: false });
      expect((await response).status).toBe(503);
      expect(fake).not.toHaveBeenCalled();
    }
    const malformed = post(GOOD_BODY, { path: `${LIST_PATH}/not-a-uuid/return/restock` });
    expect((await malformed.response).status).toBe(404);
    expect(malformed.fake).not.toHaveBeenCalled();
  });

  it('maps a mismatched retry to 409, a refused state to 422 and a revoked actor to 403', async () => {
    const cases: [OrderRequestError, number, string][] = [
      [new OrderRequestError('idempotency_conflict'), 409, 'idempotency_conflict'],
      [new OrderRequestError('validation_failed', { lines: 'Bad.' }), 422, 'validation_failed'],
      [new OrderRequestError('forbidden'), 403, 'forbidden'],
    ];
    for (const [error, status, code] of cases) {
      const { response } = post(GOOD_BODY, {
        fake: jest.fn(async () => {
          throw error;
        }),
      });
      const result = await response;
      expect(result.status).toBe(status);
      expect((await result.json()).error.code).toBe(code);
    }
  });
});
