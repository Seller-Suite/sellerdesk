import { WorkspaceRole } from '@repo/contracts';
import { Hono } from 'hono';

import { OrderRequestError } from '../../../src/modules/orders/errors';
import { createOrderRoutes } from '../../../src/modules/orders/routes';
import type { CreateOrderRequest, OrderCreator } from '../../../src/modules/orders/types';
import { MEMBER_ID, TEST_USER, WORKSPACE_ID } from '../../utils/workspaceTestApp';

const VARIANT_ID = '7d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const CUSTOMER_ID = '1d2c3b4a-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const VALID_BODY = {
  customerId: CUSTOMER_ID,
  lines: [{ variantId: VARIANT_ID, quantity: 2 }],
  shippingAddress: {
    recipientName: 'Asha Rao',
    phone: '+919812345678',
    line1: '12 MG Road',
    city: 'Bengaluru',
    state: 'Karnataka',
    postalCode: '560001',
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
  } = {}
) {
  const {
    signedIn = true,
    member = true,
    role = WorkspaceRole.AGENT,
    createEnabled = true,
  } = options;
  return new Hono().route(
    '/',
    createOrderRoutes({
      getSessionUser: async () => (signedIn ? TEST_USER : null),
      findMembership: async (workspaceId) =>
        member && workspaceId === WORKSPACE_ID ? { memberId: MEMBER_ID, role } : null,
      createOrder,
      createEnabled,
    })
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
      idempotencyKey: 'key-1',
    });
    expect(request).not.toHaveProperty('userId');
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
