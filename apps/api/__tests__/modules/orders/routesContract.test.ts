import {
  ORDER_CONTRACT_ACCEPT_VALUE,
  ORDER_CONTRACT_V2_MEDIA_TYPE,
  WorkspaceRole,
  type OrderDetail,
  type PublicOrder,
} from '@repo/contracts';
import { Hono } from 'hono';

import { createOrderRoutes } from '../../../src/modules/orders/routes';
import type { OrderCreator, OrderReader } from '../../../src/modules/orders/types';
import { UNUSED_FULFILMENT_STEPS } from '../../utils/fulfilmentRouteStubs';
import {
  oldOrderDetailResponseSchema,
  oldOrderStepResponseSchema,
  oldRestockReturnResponseSchema,
} from '../../utils/oldOrderContract';
import { MEMBER_ID, TEST_USER, WORKSPACE_ID } from '../../utils/workspaceTestApp';

const ID = (digit: string) =>
  `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(12)}`;
const ORDER_ID = ID('4');
const BASE = `/api/workspaces/${WORKSPACE_ID}/orders`;
const ADDRESS = {
  recipientName: 'TEST-ONLY Recipient',
  phone: '+12025550123',
  line1: '1 Example Road',
  city: 'Bengaluru',
  state: 'Karnataka',
  postalCode: '560001',
  country: 'IN',
};

/** A realistic current-shape order with the given method and address. */
function buildOrder(overrides: Partial<PublicOrder> = {}): PublicOrder {
  return {
    id: ORDER_ID,
    version: 2,
    orderNumber: 'ORD-000001',
    customerId: ID('1'),
    conversationId: null,
    currency: 'INR',
    status: 'new',
    paymentStatus: 'unpaid',
    fulfilmentStatus: 'unfulfilled',
    returnStatus: 'none',
    fulfilmentMethod: 'courier',
    items: [
      {
        lineId: ID('3'),
        variantId: ID('2'),
        productName: 'Cotton kurta',
        variantLabel: null,
        sku: null,
        quantity: 1,
        unitPriceMinor: 10_000,
        taxBasisPoints: 0,
        discountMinor: 0,
        grossMinor: 10_000,
        netMinor: 10_000,
        taxMinor: 0,
        totalMinor: 10_000,
      },
    ],
    totals: {
      subtotalMinor: 10_000,
      discountMinor: 0,
      taxMinor: 0,
      shippingMinor: 0,
      totalMinor: 10_000,
    },
    shippingAddress: ADDRESS,
    notes: null,
    createdAt: '2026-12-28T10:00:00.000Z',
    updatedAt: '2026-12-28T10:00:00.000Z',
    ...overrides,
  };
}

const PICKUP = buildOrder({ fulfilmentMethod: 'pickup', shippingAddress: null });
const PAYMENT = { paidMinor: 0, refundedMinor: 0, netPaidMinor: 0, remainingMinor: 10_000 };
const detailOf = (order: PublicOrder): OrderDetail => ({ ...order, payment: PAYMENT });
const V2 = { Accept: ORDER_CONTRACT_V2_MEDIA_TYPE };

/** Mounts the order routes over fakes that return the given order from every service. */
function buildApp(
  order: PublicOrder,
  options: { readOrder?: OrderReader; createOrder?: OrderCreator } = {}
) {
  const step = jest.fn(async () => ({ order, replayed: false }));
  const readOrder = options.readOrder ?? jest.fn(async () => detailOf(order));
  const createOrder = options.createOrder ?? jest.fn(async () => ({ order, replayed: false }));
  const restock = jest.fn(async () => ({
    order,
    restocked: [{ orderItemId: ID('5'), quantity: 1 }],
  }));
  const app = new Hono().route(
    '/',
    createOrderRoutes({
      ...UNUSED_FULFILMENT_STEPS,
      getSessionUser: async () => TEST_USER,
      findMembership: async () => ({ memberId: MEMBER_ID, role: WorkspaceRole.AGENT }),
      createOrder,
      createEnabled: true,
      manualCreateEnabled: true,
      listOrders: jest.fn(),
      readOrder,
      confirmOrder: step,
      cancelOrder: step,
      shipOrder: step,
      packOrder: step,
      restockReturn: restock as never,
    })
  );
  return { app, step, readOrder, createOrder, restock };
}

/** Sends a request with the given Accept header (none for an old client). */
function send(
  app: Hono,
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}
) {
  return app.request(`${BASE}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      'Idempotency-Key': 'key-1',
      ...init.headers,
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

describe('order contract negotiation on the routes', () => {
  describe('detail', () => {
    it('gives an old client the exact original shape for a courier order', async () => {
      const { app } = buildApp(buildOrder());
      const response = await send(app, `/${ORDER_ID}`);
      expect(response.status).toBe(200);
      const { order } = oldOrderDetailResponseSchema.parse(await response.json());
      expect(order).not.toHaveProperty('fulfilmentMethod');
      expect(order.shippingAddress).toEqual(ADDRESS);
      expect(response.headers.get('vary')).toBe('Accept');
    });

    it('checks returned details against an independent historical nested schema', async () => {
      const response = await send(buildApp(buildOrder()).app, `/${ORDER_ID}`);
      const { order } = oldOrderDetailResponseSchema.parse(await response.json());
      const item = order.items[0]!;
      for (const override of [
        { currency: 'USD' },
        { status: 'draft' },
        { items: [{ ...item, quantity: 10_001 }] },
        { items: [{ ...item, newField: true }] },
        { shippingAddress: { ...ADDRESS, postalCode: '012345' } },
        { totals: { ...order.totals, newField: true } },
        { payment: { ...order.payment, netPaidMinor: 2_147_483_648 } },
      ]) {
        expect(
          oldOrderDetailResponseSchema.safeParse({ order: { ...order, ...override } }).success
        ).toBe(false);
      }
    });

    it.each([
      ['no Accept', {}],
      ['*/*', { Accept: '*/*' }],
      ['application/json', { Accept: 'application/json' }],
      ['an unknown future contract', { Accept: 'application/vnd.sellerdesk.orders.v9+json' }],
      ['the v2 type refused with q=0', { Accept: `${ORDER_CONTRACT_V2_MEDIA_TYPE};q=0` }],
    ])('treats %s as the legacy contract', async (_name, headers) => {
      const { app } = buildApp(buildOrder());
      const response = await send(app, `/${ORDER_ID}`, { headers });
      expect(oldOrderDetailResponseSchema.safeParse(await response.json()).success).toBe(true);
    });

    it('gives a current client the new shape, including an address-free order', async () => {
      for (const headers of [V2, { Accept: ORDER_CONTRACT_ACCEPT_VALUE }]) {
        const courier = await send(buildApp(buildOrder()).app, `/${ORDER_ID}`, { headers });
        expect((await courier.json()).order).toMatchObject({ fulfilmentMethod: 'courier' });
        const pickup = await send(buildApp(PICKUP).app, `/${ORDER_ID}`, { headers });
        expect(pickup.status).toBe(200);
        expect((await pickup.json()).order).toMatchObject({
          fulfilmentMethod: 'pickup',
          shippingAddress: null,
        });
      }
    });

    it('refuses an old client for a non-courier order with no order data', async () => {
      const response = await send(buildApp(PICKUP).app, `/${ORDER_ID}`);
      expect(response.status).toBe(426);
      expect(await response.json()).toEqual({
        error: { code: 'client_upgrade_required', message: expect.any(String) },
      });
    });
  });

  describe('state-changing steps', () => {
    it('answers an old client in the original step shape and a current client in the new one', async () => {
      const { app } = buildApp(buildOrder());
      const legacy = await send(app, `/${ORDER_ID}/confirm`, { method: 'POST' });
      expect(oldOrderStepResponseSchema.safeParse(await legacy.json()).success).toBe(true);
      const current = await send(app, `/${ORDER_ID}/confirm`, { method: 'POST', headers: V2 });
      expect((await current.json()).order.fulfilmentMethod).toBe('courier');
    });

    it('answers restock in the original shape for an old client', async () => {
      const { app } = buildApp(buildOrder());
      const response = await send(app, `/${ORDER_ID}/return/restock`, {
        method: 'POST',
        body: { lines: [{ orderItemId: ID('5'), quantity: 1 }] },
      });
      expect(oldRestockReturnResponseSchema.safeParse(await response.json()).success).toBe(true);
    });

    it.each(['confirm', 'cancel', 'ship'])(
      'refuses an old client on a non-courier order before the %s service runs',
      async (name) => {
        const { app, step, readOrder } = buildApp(PICKUP);
        const response = await send(app, `/${ORDER_ID}/${name}`, { method: 'POST' });
        expect(response.status).toBe(426);
        expect(readOrder).toHaveBeenCalledTimes(1);
        expect(step).not.toHaveBeenCalled();
      }
    );

    it('lets a current client run the step with no extra read', async () => {
      const { app, step, readOrder } = buildApp(PICKUP);
      const response = await send(app, `/${ORDER_ID}/ship`, { method: 'POST', headers: V2 });
      expect(response.status).toBe(200);
      expect(step).toHaveBeenCalledTimes(1);
      expect(readOrder).not.toHaveBeenCalled();
    });

    it('lets the service answer for an order it cannot find, rather than guessing from the read', async () => {
      const { app, step } = buildApp(buildOrder(), { readOrder: jest.fn(async () => null) });
      const response = await send(app, `/${ORDER_ID}/confirm`, { method: 'POST' });
      expect(response.status).toBe(200);
      expect(step).toHaveBeenCalledTimes(1);
    });
  });

  describe('create', () => {
    const courierBody = {
      customerId: ID('1'),
      lines: [{ variantId: ID('2'), quantity: 1 }],
      shippingAddress: ADDRESS,
    };
    const pickupBody = {
      customerId: ID('1'),
      lines: [{ variantId: ID('2'), quantity: 1 }],
      fulfilmentMethod: 'pickup',
    };

    it('answers an old client creating a courier order in the original shape', async () => {
      const { app } = buildApp(buildOrder());
      const response = await send(app, '', { method: 'POST', body: courierBody });
      expect(response.status).toBe(201);
      expect(oldOrderStepResponseSchema.safeParse(await response.json()).success).toBe(true);
    });

    it('refuses an old client that names a non-courier method before the creator runs', async () => {
      const { app, createOrder } = buildApp(PICKUP);
      const response = await send(app, '', { method: 'POST', body: pickupBody });
      expect(response.status).toBe(426);
      expect(createOrder).not.toHaveBeenCalled();
    });

    it('creates the non-courier order for a current client and answers in the new shape', async () => {
      const { app, createOrder } = buildApp(PICKUP);
      const response = await send(app, '', { method: 'POST', body: pickupBody, headers: V2 });
      expect(response.status).toBe(201);
      expect((await response.json()).order).toMatchObject({
        fulfilmentMethod: 'pickup',
        shippingAddress: null,
      });
      expect(createOrder).toHaveBeenCalledTimes(1);
    });

    it('refuses to answer an old client with an order it cannot represent even if the creator returned one', async () => {
      const { app } = buildApp(PICKUP);
      const response = await send(app, '', { method: 'POST', body: courierBody });
      expect(response.status).toBe(426);
    });
  });
});
