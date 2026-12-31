import { randomUUID } from 'node:crypto';

import {
  WorkspaceRole,
  listOrdersResponseSchema,
  orderDetailResponseSchema,
  orderStepResponseSchema,
  restockReturnResponseSchema,
  type CreateManualOrderInput,
  type FulfilmentMethod,
} from '@repo/contracts';
import {
  orderItems,
  orderPaymentEntries,
  orders,
  productVariants,
  stockMovements,
  type Database,
} from '@repo/database';
import { asc, eq } from 'drizzle-orm';
import { Hono } from 'hono';

import { createApp } from '../../src/app';
import { cancelOrder } from '../../src/modules/orders/cancelOrder';
import { confirmOrder } from '../../src/modules/orders/confirmOrder';
import { createManualOrder } from '../../src/modules/orders/createOrder';
import {
  deliverOrder,
  packOrder,
  processOrder,
  returnOrderToOrigin,
  shipOrder,
  unpackOrder,
} from '../../src/modules/orders/fulfilOrder';
import { getOrder, listOrders } from '../../src/modules/orders/readOrders';
import { restockReturn } from '../../src/modules/orders/restockReturn';
import {
  approveReturn,
  closeReturn,
  receiveReturn,
  rejectReturn,
  requestReturn,
} from '../../src/modules/orders/returnOrder';
import { createOrderRoutes } from '../../src/modules/orders/routes';
import { FULFILMENT_CONTRACT_HEADERS } from '../utils/orderContract';
import { orderTenant, type OrderTenant } from '../utils/orderFixtures';
import {
  oldOrderDetailResponseSchema,
  oldOrderStepResponseSchema,
  oldRestockReturnResponseSchema,
} from '../utils/oldOrderContract';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

const ADDRESS = {
  recipientName: 'TEST-ONLY Recipient',
  phone: '+12025550100',
  line1: 'TEST-ONLY Address Line',
  city: 'TEST-ONLY City',
  state: 'TEST-ONLY State',
  postalCode: '999999',
  country: 'IN',
};

/** Every state-changing order endpoint, with the body it takes. */
const MUTATING_ENDPOINTS = [
  { name: 'confirm' },
  { name: 'cancel' },
  { name: 'process' },
  { name: 'pack', body: { expectedVersion: 1 } },
  { name: 'unpack', body: { expectedVersion: 1 } },
  { name: 'ship' },
  { name: 'deliver' },
  { name: 'return-to-origin' },
  { name: 'return/request' },
  { name: 'return/approve' },
  { name: 'return/reject' },
  { name: 'return/receive' },
  { name: 'return/close' },
  {
    name: 'return/restock',
    body: { lines: [{ orderItemId: '00000000-0000-4000-8000-000000000000', quantity: 1 }] },
  },
] as const;

const NON_COURIER_METHODS = ['pickup', 'counter', 'local_delivery'] as const;

describe('order response contract compatibility over HTTP (real Postgres)', () => {
  let test: TestDatabase;
  let db: Database;
  let tenant: OrderTenant;
  let other: OrderTenant;

  beforeAll(async () => {
    test = await createTestDatabase();
    db = test.db;
  });
  afterAll(async () => {
    await test?.dispose();
  });
  beforeEach(async () => {
    await test.truncateAll();
    tenant = await orderTenant(db);
    other = await orderTenant(db);
  });

  /** The real order routes over the real services, composed in the real app, with the write gate as given. */
  function composeApp(ordersEnabled = true) {
    return createApp({
      corsOrigins: [],
      authHandler: new Hono() as never,
      inboxRoutes: new Hono() as never,
      productRoutes: new Hono() as never,
      workspaceRoutes: new Hono() as never,
      orderPaymentRoutes: new Hono() as never,
      orderRoutes: createOrderRoutes({
        getSessionUser: async () => ({ id: tenant.userId, name: 'Seller', role: 'user' }),
        findMembership: async (workspaceId) =>
          workspaceId === tenant.workspaceId
            ? { memberId: tenant.memberId, role: WorkspaceRole.AGENT }
            : null,
        createOrder: (request) => createManualOrder(db, request),
        createEnabled: ordersEnabled,
        manualCreateEnabled: ordersEnabled,
        listOrders: (request) => listOrders(db, request),
        readOrder: (request) => getOrder(db, request),
        confirmOrder: (request) => confirmOrder(db, request),
        cancelOrder: (request) => cancelOrder(db, request),
        processOrder: (request) => processOrder(db, request),
        packOrder: (request) => packOrder(db, request),
        shipOrder: (request) => shipOrder(db, request),
        deliverOrder: (request) => deliverOrder(db, request),
        unpackOrder: (request) => unpackOrder(db, request),
        returnOrderToOrigin: (request) => returnOrderToOrigin(db, request),
        requestReturn: (request) => requestReturn(db, request),
        approveReturn: (request) => approveReturn(db, request),
        rejectReturn: (request) => rejectReturn(db, request),
        receiveReturn: (request) => receiveReturn(db, request),
        closeReturn: (request) => closeReturn(db, request),
        restockReturn: (request) => restockReturn(db, request),
      }),
    });
  }

  type App = ReturnType<typeof composeApp>;

  /** An old installed client sends no Accept; a current client names the fulfilment-method contract. */
  const OLD = {};
  const CURRENT = FULFILMENT_CONTRACT_HEADERS;

  /** Sends a request as a client of the given contract to the tenant's workspace (or another path). */
  function send(
    app: App,
    path: string,
    init: {
      method?: 'GET' | 'POST';
      body?: unknown;
      key?: string;
      headers?: Record<string, string>;
      workspaceId?: string;
    } = {}
  ) {
    const headers: Record<string, string> = { ...init.headers };
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    if (init.key) headers['idempotency-key'] = init.key;
    return app.request(`/api/workspaces/${init.workspaceId ?? tenant.workspaceId}${path}`, {
      method: init.method ?? 'GET',
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  }

  /** A create body for the method, with an address exactly when the method needs one. */
  function body(method?: FulfilmentMethod): CreateManualOrderInput {
    const needsAddress =
      method === undefined || method === 'courier' || method === 'local_delivery';
    return {
      customerId: tenant.customerId,
      lines: [{ variantId: tenant.variantId, quantity: 2, discountMinor: 0 }],
      shippingMinor: 0,
      ...(method === undefined ? {} : { fulfilmentMethod: method }),
      ...(needsAddress ? { shippingAddress: ADDRESS } : {}),
    };
  }

  /** Creates an order as a current client and returns its id. */
  async function createAs(app: App, method: FulfilmentMethod, key = 'seed-' + randomUUID()) {
    const response = await send(app, '/orders', {
      method: 'POST',
      key,
      body: body(method),
      headers: CURRENT,
    });
    expect(response.status).toBe(201);
    return (await response.json()).order.id as string;
  }

  /** The stock counters of the tenant's variant. */
  async function stock() {
    const [variant] = await db
      .select({ onHand: productVariants.onHand, reserved: productVariants.reserved })
      .from(productVariants)
      .where(eq(productVariants.id, tenant.variantId));
    return variant!;
  }

  /** Everything an order step may write, in a stable order. */
  async function snapshot() {
    return {
      orders: await db.select().from(orders).orderBy(asc(orders.orderSequence)),
      variants: await db.select().from(productVariants).orderBy(asc(productVariants.id)),
      movements: await db.select().from(stockMovements).orderBy(asc(stockMovements.id)),
      payments: await db.select().from(orderPaymentEntries),
    };
  }

  /** The two contracts' parsers for the same endpoint kinds. */
  const PARSERS = {
    old: {
      step: oldOrderStepResponseSchema,
      detail: oldOrderDetailResponseSchema,
      restock: oldRestockReturnResponseSchema,
    },
    current: {
      step: orderStepResponseSchema,
      detail: orderDetailResponseSchema,
      restock: restockReturnResponseSchema,
    },
  } as const;

  /**
   * Drives one order through the whole lifecycle over HTTP as a client of one contract, parsing every
   * response with that contract's strict schema, and returns the order from the last response.
   */
  async function runJourney(
    app: App,
    client: 'old' | 'current',
    method: FulfilmentMethod
  ): Promise<{ id: string; fulfilmentMethod?: string; shippingAddress: unknown }> {
    const parsers = PARSERS[client];
    const headers = client === 'old' ? OLD : CURRENT;
    const create = async (key: string) =>
      send(app, '/orders', {
        method: 'POST',
        key,
        // An old client cannot name a method, so it creates courier orders by omitting it.
        body: client === 'old' ? body() : body(method),
        headers,
      });
    const key = 'journey-' + randomUUID();
    const created = await create(key);
    expect(created.status).toBe(201);
    let order = parsers.step.parse(await created.json()).order;
    const replay = await create(key);
    expect(replay.status).toBe(200);
    expect(parsers.step.parse(await replay.json()).order.id).toBe(order.id);

    const detail = await send(app, `/orders/${order.id}`, { headers });
    expect(detail.status).toBe(200);
    parsers.detail.parse(await detail.json());

    const step = async (name: string, stepBody?: unknown) => {
      const response = await send(app, `/orders/${order.id}/${name}`, {
        method: 'POST',
        body: stepBody,
        headers,
      });
      expect([name, response.status]).toEqual([name, 200]);
      order = parsers.step.parse(await response.json()).order;
    };
    await step('confirm');
    await step('process');
    await step('pack', { expectedVersion: order.version });
    await step('unpack', { expectedVersion: order.version });
    await step('pack', { expectedVersion: order.version });
    await step('ship');
    await step('deliver');
    await step('return/request');
    await step('return/approve');
    await step('return/receive');
    const [line] = await db.select().from(orderItems).where(eq(orderItems.orderId, order.id));
    const restock = await send(app, `/orders/${order.id}/return/restock`, {
      method: 'POST',
      body: { lines: [{ orderItemId: line!.id, quantity: 1 }] },
      headers,
    });
    expect(restock.status).toBe(200);
    order = parsers.restock.parse(await restock.json()).order;
    await step('return/close');
    expect(order.returnStatus).toBe('closed');
    return order as { id: string; fulfilmentMethod?: string; shippingAddress: unknown };
  }

  describe('an old installed client (strict original schemas) against courier orders', () => {
    it('runs the whole lifecycle, replay, detail and restock with the exact original shape', async () => {
      const app = composeApp();
      const order = await runJourney(app, 'old', 'courier');
      expect(order).not.toHaveProperty('fulfilmentMethod');
      expect(order.shippingAddress).toEqual(ADDRESS);
      expect(await stock()).toEqual({ onHand: 9, reserved: 0 });
    });

    it('runs the cancel and return-to-origin paths with the exact original shape', async () => {
      const app = composeApp();
      /** Creates a courier order as an old client and returns it. */
      const createOld = async (key: string) => {
        const response = await send(app, '/orders', { method: 'POST', key, body: body() });
        expect(response.status).toBe(201);
        return oldOrderStepResponseSchema.parse(await response.json()).order;
      };
      const toCancel = await createOld('old-cancel');
      for (const name of ['confirm', 'cancel']) {
        const response = await send(app, `/orders/${toCancel.id}/${name}`, { method: 'POST' });
        expect(response.status).toBe(200);
        expect(oldOrderStepResponseSchema.parse(await response.json()).order.id).toBe(toCancel.id);
      }
      let version = (await createOld('old-rto')).version;
      const rto = await db.select().from(orders).where(eq(orders.idempotencyKey, 'old-rto'));
      for (const name of ['confirm', 'process', 'pack', 'ship', 'return-to-origin']) {
        const response = await send(app, `/orders/${rto[0]!.id}/${name}`, {
          method: 'POST',
          body: name === 'pack' ? { expectedVersion: version } : undefined,
        });
        expect([name, response.status]).toEqual([name, 200]);
        version = oldOrderStepResponseSchema.parse(await response.json()).order.version;
      }
      expect((await stock()).reserved).toBe(0);
    });

    it('lists and searches with the unchanged row shape and names every order', async () => {
      const app = composeApp();
      await createAs(app, 'courier');
      await createAs(app, 'pickup');
      await createAs(app, 'local_delivery');
      const page = await send(app, '/orders?limit=25', { headers: OLD });
      expect(page.status).toBe(200);
      const parsed = listOrdersResponseSchema.parse(await page.json());
      expect(parsed.items).toHaveLength(3);
      for (const item of parsed.items) {
        expect(Object.keys(item)).not.toContain('fulfilmentMethod');
        expect(Object.keys(item)).not.toContain('shippingAddress');
      }
      const search = await send(app, '/orders/search', {
        method: 'POST',
        body: { search: 'ORD-', limit: 25 },
        headers: OLD,
      });
      expect(search.status).toBe(200);
      expect(listOrdersResponseSchema.parse(await search.json()).items).toHaveLength(3);
    });

    it('sets Vary: Accept so no cache serves one contract to the other', async () => {
      const app = composeApp();
      const id = await createAs(app, 'courier');
      for (const headers of [OLD, CURRENT]) {
        const response = await send(app, `/orders/${id}`, { headers });
        expect(response.headers.get('vary')).toMatch(/accept/i);
      }
    });
  });

  describe('a current client (fulfilment-method contract)', () => {
    it.each(['courier', 'local_delivery', 'pickup', 'counter'] as const)(
      'runs the whole lifecycle of a %s order with the strict current schemas and the same stock effects',
      async (method) => {
        const app = composeApp();
        const order = await runJourney(app, 'current', method);
        expect(order.fulfilmentMethod).toBe(method);
        expect(order.shippingAddress === null).toBe(method === 'pickup' || method === 'counter');
        expect(await stock()).toEqual({ onHand: 9, reserved: 0 });
      }
    );

    it('moves stock identically for a pickup order and a courier order', async () => {
      const app = composeApp();
      await runJourney(app, 'old', 'courier');
      const afterCourier = await stock();
      await runJourney(app, 'current', 'pickup');
      const afterPickup = await stock();
      expect(afterCourier).toEqual({ onHand: 9, reserved: 0 });
      expect(afterPickup).toEqual({ onHand: 8, reserved: 0 });
    });
  });

  describe('an old client against orders it cannot represent', () => {
    it.each(NON_COURIER_METHODS)(
      'refuses to read a %s order, with no order data and no made-up address',
      async (method) => {
        const app = composeApp();
        const id = await createAs(app, method);
        const response = await send(app, `/orders/${id}`, { headers: OLD });
        expect(response.status).toBe(426);
        const json = await response.json();
        expect(json).toEqual({
          error: { code: 'client_upgrade_required', message: expect.any(String) },
        });
        const text = JSON.stringify(json);
        for (const leaked of [id, 'ORD-', 'shippingAddress', method, ADDRESS.line1]) {
          expect(text).not.toContain(leaked);
        }
        const current = await send(app, `/orders/${id}`, { headers: CURRENT });
        expect(current.status).toBe(200);
        expect((await current.json()).order.fulfilmentMethod).toBe(method);
      }
    );

    it.each(NON_COURIER_METHODS)(
      'refuses every state-changing endpoint on a %s order before writing anything',
      async (method) => {
        const app = composeApp();
        const id = await createAs(app, method);
        const before = await snapshot();
        for (const endpoint of MUTATING_ENDPOINTS) {
          const response = await send(app, `/orders/${id}/${endpoint.name}`, {
            method: 'POST',
            body: 'body' in endpoint ? endpoint.body : undefined,
            headers: OLD,
          });
          expect([endpoint.name, response.status]).toEqual([endpoint.name, 426]);
          expect((await response.json()).error.code).toBe('client_upgrade_required');
        }
        expect(await snapshot()).toEqual(before);
        expect(await stock()).toEqual({ onHand: 10, reserved: 0 });
        // The order is untouched and a current client can still run it.
        const confirm = await send(app, `/orders/${id}/confirm`, {
          method: 'POST',
          headers: CURRENT,
        });
        expect(confirm.status).toBe(200);
        expect(await stock()).toEqual({ onHand: 10, reserved: 2 });
      }
    );

    it('refuses before the body is validated and answers 404, not 426, for an unknown or foreign order', async () => {
      const app = composeApp();
      const id = await createAs(app, 'pickup');
      const badBody = await send(app, `/orders/${id}/pack`, {
        method: 'POST',
        body: { expectedVersion: 'nope' },
        headers: OLD,
      });
      expect(badBody.status).toBe(426);
      const unknown = await send(app, `/orders/${randomUUID()}/confirm`, {
        method: 'POST',
        headers: OLD,
      });
      expect(unknown.status).toBe(404);
      const malformed = await send(app, '/orders/not-a-uuid/confirm', {
        method: 'POST',
        headers: OLD,
      });
      expect(malformed.status).toBe(404);
      // Another workspace's order id, asked for through this workspace, is the same 404.
      const foreign = await createManualOrder(db, {
        userId: other.userId,
        workspaceId: other.workspaceId,
        memberId: other.memberId,
        permissions: ['orders.create', 'inbox.read'],
        idempotencyKey: 'foreign-' + randomUUID(),
        input: {
          customerId: other.customerId,
          lines: [{ variantId: other.variantId, quantity: 1, discountMinor: 0 }],
          shippingMinor: 0,
          fulfilmentMethod: 'pickup',
        },
      });
      for (const path of [`/orders/${foreign.order.id}`, `/orders/${foreign.order.id}/confirm`]) {
        const response = await send(app, path, {
          method: path.endsWith('confirm') ? 'POST' : 'GET',
          headers: OLD,
        });
        expect(response.status).toBe(404);
      }
    });

    it('keeps the write gate in front: a gated-off server answers 503 and reads nothing', async () => {
      const id = await createAs(composeApp(), 'pickup');
      const before = await snapshot();
      const gated = await send(composeApp(false), `/orders/${id}/confirm`, {
        method: 'POST',
        headers: OLD,
      });
      expect(gated.status).toBe(503);
      expect(await snapshot()).toEqual(before);
    });

    it('does not create a non-courier order for a client that cannot read it back', async () => {
      const app = composeApp();
      for (const method of NON_COURIER_METHODS) {
        const response = await send(app, '/orders', {
          method: 'POST',
          key: `old-${method}`,
          body: body(method),
          headers: OLD,
        });
        expect([method, response.status]).toEqual([method, 426]);
      }
      expect(await db.select().from(orders)).toHaveLength(0);
    });

    it('still lists every order, silently omitting none', async () => {
      const app = composeApp();
      const ids = [
        await createAs(app, 'courier'),
        await createAs(app, 'pickup'),
        await createAs(app, 'counter'),
        await createAs(app, 'local_delivery'),
      ];
      const page = await send(app, '/orders?limit=25', { headers: OLD });
      const listed = listOrdersResponseSchema.parse(await page.json()).items.map((item) => item.id);
      expect(listed.sort()).toEqual([...ids].sort());
    });
  });

  describe('idempotent replay across contracts', () => {
    it('replays a courier order created by a current client for an old client, in the old shape', async () => {
      const app = composeApp();
      const key = 'cross-1';
      const first = await send(app, '/orders', {
        method: 'POST',
        key,
        body: body('courier'),
        headers: CURRENT,
      });
      expect(first.status).toBe(201);
      const created = orderStepResponseSchema.parse(await first.json()).order;
      const replay = await send(app, '/orders', {
        method: 'POST',
        key,
        body: body(),
        headers: OLD,
      });
      expect(replay.status).toBe(200);
      const replayed = oldOrderStepResponseSchema.parse(await replay.json()).order;
      expect(replayed.id).toBe(created.id);
      expect(await db.select().from(orders)).toHaveLength(1);
    });

    it('replays an old client’s order for a current client, in the current shape', async () => {
      const app = composeApp();
      const key = 'cross-2';
      const first = await send(app, '/orders', { method: 'POST', key, body: body(), headers: OLD });
      expect(first.status).toBe(201);
      const created = oldOrderStepResponseSchema.parse(await first.json()).order;
      const replay = await send(app, '/orders', {
        method: 'POST',
        key,
        body: body(),
        headers: CURRENT,
      });
      expect(replay.status).toBe(200);
      expect(orderStepResponseSchema.parse(await replay.json()).order).toMatchObject({
        id: created.id,
        fulfilmentMethod: 'courier',
      });
    });

    it('conflicts, with 409 and no data, when a key is reused for a different method by either client', async () => {
      const app = composeApp();
      await createAs(app, 'pickup', 'cross-3');
      const old = await send(app, '/orders', {
        method: 'POST',
        key: 'cross-3',
        body: body(),
        headers: OLD,
      });
      expect(old.status).toBe(409);
      expect((await old.json()).error.code).toBe('idempotency_conflict');
      const current = await send(app, '/orders', {
        method: 'POST',
        key: 'cross-3',
        body: body('counter'),
        headers: CURRENT,
      });
      expect(current.status).toBe(409);
      expect(await db.select().from(orders)).toHaveLength(1);
    });

    it('refuses an old client replaying a non-courier key with the same non-courier body, writing nothing', async () => {
      const app = composeApp();
      await createAs(app, 'pickup', 'cross-4');
      const before = await snapshot();
      const replay = await send(app, '/orders', {
        method: 'POST',
        key: 'cross-4',
        body: body('pickup'),
        headers: OLD,
      });
      expect(replay.status).toBe(426);
      expect(await snapshot()).toEqual(before);
    });
  });
});
