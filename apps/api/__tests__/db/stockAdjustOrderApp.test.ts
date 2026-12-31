import { randomUUID } from 'node:crypto';

import { WorkspaceRole } from '@repo/contracts';
import { customers, productVariants, stockMovements, type Database } from '@repo/database';
import { eq } from 'drizzle-orm';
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
import {
  approveReturn,
  closeReturn,
  receiveReturn,
  rejectReturn,
  requestReturn,
} from '../../src/modules/orders/returnOrder';
import { restockReturn } from '../../src/modules/orders/restockReturn';
import { createOrderRoutes } from '../../src/modules/orders/routes';
import { adjustStock } from '../../src/modules/productManagement/adjustStock';
import { createProduct } from '../../src/modules/productManagement/createProduct';
import { catalogWritePolicy } from '../../src/modules/productManagement/policy';
import { createProductRoutes } from '../../src/modules/products/routes';
import {
  addCatalogMember,
  catalogTenant,
  productBody,
  type CatalogActor,
} from '../utils/productFixtures';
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

describe('composed app: manual stock adjustment against order reserve, deduct and cancel (real Postgres)', () => {
  let test: TestDatabase;
  let db: Database;
  let admin: CatalogActor;
  let agent: CatalogActor;
  let variantId: string;
  let customerId: string;

  beforeAll(async () => {
    test = await createTestDatabase();
    db = test.db;
  });
  afterAll(async () => {
    await test?.dispose();
  });
  beforeEach(async () => {
    await test.truncateAll();
    admin = await catalogTenant(db, WorkspaceRole.ADMIN);
    agent = await addCatalogMember(db, admin.workspaceId, WorkspaceRole.AGENT);
    const { product } = await createProduct(
      db,
      {
        actor: admin,
        idempotencyKey: `adjust-order-seed-${randomUUID()}`,
        input: productBody({
          variants: [{ sku: 'AO-' + randomUUID().slice(0, 8), salePriceMinor: 10_000 }],
        }),
      },
      catalogWritePolicy
    );
    variantId = product.variants[0]!.id;
    await db.update(productVariants).set({ onHand: 10 }).where(eq(productVariants.id, variantId));
    const [customer] = await db
      .insert(customers)
      .values({ workspaceId: admin.workspaceId, displayName: 'TEST-ONLY Customer' })
      .returning();
    customerId = customer!.id;
  });

  /** Composes the real order and catalog routes with each write gate set independently. */
  function composeApp(gates: { orders: boolean; catalog: boolean }) {
    const members = new Map(
      [admin, agent].map((actor) => [
        actor.userId,
        { actor, role: actor === admin ? WorkspaceRole.ADMIN : WorkspaceRole.AGENT },
      ])
    );
    const getSessionUser = async (headers: Headers) => {
      const userId = headers.get('x-test-user');
      return userId ? { id: userId, name: 'Seller', role: 'user' } : null;
    };
    const findMembership = async (workspaceId: string, userId: string) => {
      const entry = members.get(userId);
      return entry && entry.actor.workspaceId === workspaceId
        ? { memberId: entry.actor.memberId, role: entry.role }
        : null;
    };
    return createApp({
      corsOrigins: [],
      authHandler: new Hono() as never,
      inboxRoutes: new Hono() as never,
      workspaceRoutes: new Hono() as never,
      orderRoutes: createOrderRoutes({
        getSessionUser,
        findMembership,
        createOrder: (request) => createManualOrder(db, request),
        createEnabled: gates.orders,
        manualCreateEnabled: gates.orders,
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
      productRoutes: createProductRoutes({
        db,
        getSessionUser,
        findMembership,
        createProduct: (request) => createProduct(db, request, catalogWritePolicy),
        adjustStock: (request) => adjustStock(db, request, catalogWritePolicy),
        createEnabled: gates.catalog,
        stockAdjustEnabled: gates.catalog,
      }),
    });
  }

  type App = ReturnType<typeof composeApp>;

  /** Sends a request to the admin's workspace as the admin unless another user is given. */
  function send(
    app: App,
    path: string,
    init: { method?: string; body?: unknown; key?: string; user?: CatalogActor } = {}
  ) {
    const headers: Record<string, string> = { 'x-test-user': (init.user ?? admin).userId };
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    if (init.key) headers['idempotency-key'] = init.key;
    return app.request(`/api/workspaces/${admin.workspaceId}${path}`, {
      method: init.method ?? 'GET',
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  }

  /** Posts one stock adjustment for the variant with a fresh key unless one is given. */
  function adjust(app: App, quantity: number, key: string = randomUUID(), user?: CatalogActor) {
    return send(app, `/products/variants/${variantId}/stock-adjustments`, {
      method: 'POST',
      key,
      user,
      body: { quantity, reason: 'Recount after stocktake' },
    });
  }

  /** Creates and confirms one order of the given quantity over HTTP, reserving its stock. */
  async function confirmedOrder(app: App, quantity: number) {
    const created = await send(app, '/orders', {
      method: 'POST',
      key: `order-${randomUUID()}`,
      body: {
        customerId,
        lines: [{ variantId, quantity, discountMinor: 0 }],
        shippingMinor: 0,
        shippingAddress: ADDRESS,
      },
    });
    expect(created.status).toBe(201);
    const orderId = (await created.json()).order.id as string;
    const confirmed = await send(app, `/orders/${orderId}/confirm`, { method: 'POST' });
    expect(confirmed.status).toBe(200);
    return orderId;
  }

  /** The order version the API shows publicly, which pack and unpack must echo back as expectedVersion. */
  async function publicVersion(app: App, orderId: string): Promise<number> {
    const response = await send(app, `/orders/${orderId}`);
    expect(response.status).toBe(200);
    return (await response.json()).order.version as number;
  }

  /** Posts one fulfilment step; pack carries the version the caller saw (the current one unless given). */
  async function fulfil(app: App, orderId: string, name: string, seenVersion?: number) {
    const body =
      name === 'pack' || name === 'unpack'
        ? { expectedVersion: seenVersion ?? (await publicVersion(app, orderId)) }
        : undefined;
    return send(app, `/orders/${orderId}/${name}`, { method: 'POST', body });
  }

  /** The variant's stock counts straight from the table. */
  async function level() {
    const [row] = await db
      .select({ onHand: productVariants.onHand, reserved: productVariants.reserved })
      .from(productVariants)
      .where(eq(productVariants.id, variantId));
    return row!;
  }

  /** The kinds of stock movement recorded so far, sorted. */
  async function movementKinds() {
    return (await db.select({ kind: stockMovements.kind }).from(stockMovements))
      .map((row) => row.kind)
      .sort();
  }

  it('refuses stock below an order reservation, allows down to it, and frees the rest on cancel', async () => {
    const app = composeApp({ orders: true, catalog: true });
    const orderId = await confirmedOrder(app, 3);
    expect(await level()).toEqual({ onHand: 10, reserved: 3 });

    const refused = await adjust(app, -8);
    expect(refused.status).toBe(409);
    expect((await refused.json()).error.code).toBe('stock_conflict');
    expect(await level()).toEqual({ onHand: 10, reserved: 3 });

    expect((await adjust(app, -7)).status).toBe(201);
    expect(await level()).toEqual({ onHand: 3, reserved: 3 });

    expect((await send(app, `/orders/${orderId}/cancel`, { method: 'POST' })).status).toBe(200);
    expect(await level()).toEqual({ onHand: 3, reserved: 0 });
    expect((await adjust(app, -3)).status).toBe(201);
    expect(await level()).toEqual({ onHand: 0, reserved: 0 });
    expect(await movementKinds()).toEqual(['adjustment', 'adjustment', 'release', 'reserve']);
  });

  it('lets a new order reserve only what an adjustment left available', async () => {
    const app = composeApp({ orders: true, catalog: true });
    expect((await adjust(app, -8)).status).toBe(201);
    const created = await send(app, '/orders', {
      method: 'POST',
      key: `order-${randomUUID()}`,
      body: {
        customerId,
        lines: [{ variantId, quantity: 3, discountMinor: 0 }],
        shippingMinor: 0,
        shippingAddress: ADDRESS,
      },
    });
    const orderId = (await created.json()).order.id as string;
    const confirm = await send(app, `/orders/${orderId}/confirm`, { method: 'POST' });
    expect(confirm.status).toBe(422);
    expect(await level()).toEqual({ onHand: 2, reserved: 0 });
    expect((await adjust(app, 1)).status).toBe(201);
    expect((await send(app, `/orders/${orderId}/confirm`, { method: 'POST' })).status).toBe(200);
    expect(await level()).toEqual({ onHand: 3, reserved: 3 });
  });

  it('adds to stock after shipment deducted it, without touching the deduction', async () => {
    const app = composeApp({ orders: true, catalog: true });
    const orderId = await confirmedOrder(app, 3);
    for (const name of ['process', 'pack', 'ship']) {
      expect((await fulfil(app, orderId, name)).status).toBe(200);
    }
    expect(await level()).toEqual({ onHand: 7, reserved: 0 });
    const key = 'after-ship-key';
    const first = await adjust(app, 2, key);
    expect(first.status).toBe(201);
    expect(await level()).toEqual({ onHand: 9, reserved: 0 });
    expect(await movementKinds()).toEqual(['adjustment', 'deduct', 'reserve']);

    const replay = await adjust(app, 2, key);
    expect(replay.status).toBe(200);
    expect((await replay.json()).adjustment).toEqual((await first.json()).adjustment);
    expect(await level()).toEqual({ onHand: 9, reserved: 0 });
    expect(await movementKinds()).toEqual(['adjustment', 'deduct', 'reserve']);
  });

  it('keeps the invariant when a confirmation and a removal race for the same stock', async () => {
    const app = composeApp({ orders: true, catalog: true });
    const created = await send(app, '/orders', {
      method: 'POST',
      key: `order-${randomUUID()}`,
      body: {
        customerId,
        lines: [{ variantId, quantity: 6, discountMinor: 0 }],
        shippingMinor: 0,
        shippingAddress: ADDRESS,
      },
    });
    const orderId = (await created.json()).order.id as string;

    const [confirm, removal] = await Promise.all([
      send(app, `/orders/${orderId}/confirm`, { method: 'POST' }),
      adjust(app, -8),
    ]);
    const stock = await level();
    expect(stock.reserved).toBeLessThanOrEqual(stock.onHand);
    if (confirm.status === 200) {
      expect(removal.status).toBe(409);
      expect(stock).toEqual({ onHand: 10, reserved: 6 });
      expect(await movementKinds()).toEqual(['reserve']);
    } else {
      expect(confirm.status).toBe(422);
      expect(removal.status).toBe(201);
      expect(stock).toEqual({ onHand: 2, reserved: 0 });
      expect(await movementKinds()).toEqual(['adjustment']);
    }
  });

  it('lets a shipment and a removal of the rest both succeed in either order, without deadlock', async () => {
    const app = composeApp({ orders: true, catalog: true });
    const orderId = await confirmedOrder(app, 3);
    for (const name of ['process', 'pack']) {
      expect((await fulfil(app, orderId, name)).status).toBe(200);
    }
    const [ship, removal] = await Promise.all([fulfil(app, orderId, 'ship'), adjust(app, -7)]);
    expect(ship.status).toBe(200);
    expect(removal.status).toBe(201);
    expect(await level()).toEqual({ onHand: 0, reserved: 0 });
    expect(await movementKinds()).toEqual(['adjustment', 'deduct', 'reserve']);
  });

  it('keeps the strict order version guard on pack while stock is adjusted, touching no stock on a stale version', async () => {
    const app = composeApp({ orders: true, catalog: true });
    const orderId = await confirmedOrder(app, 3);
    expect((await fulfil(app, orderId, 'process')).status).toBe(200);
    const seen = await publicVersion(app, orderId);
    expect((await adjust(app, 2)).status).toBe(201);

    const stale = await fulfil(app, orderId, 'pack', seen - 1);
    expect(stale.status).toBe(409);
    expect((await stale.json()).error.code).toBe('order_version_conflict');
    expect(await level()).toEqual({ onHand: 12, reserved: 3 });

    expect((await fulfil(app, orderId, 'pack', seen)).status).toBe(200);
    expect((await fulfil(app, orderId, 'ship')).status).toBe(200);
    expect(await level()).toEqual({ onHand: 9, reserved: 0 });
    expect(await movementKinds()).toEqual(['adjustment', 'deduct', 'reserve']);
  });

  it('applies many racing adjustments and a cancel without losing or duplicating stock', async () => {
    const app = composeApp({ orders: true, catalog: true });
    const orderId = await confirmedOrder(app, 4);
    const results = await Promise.all([
      send(app, `/orders/${orderId}/cancel`, { method: 'POST' }),
      ...Array.from({ length: 6 }, () => adjust(app, 1)),
    ]);
    expect(results.map((response) => response.status).sort()).toEqual([
      200, 201, 201, 201, 201, 201, 201,
    ]);
    expect(await level()).toEqual({ onHand: 16, reserved: 0 });
  });

  it('keeps manual stock adjustments and a return lifecycle independent: neither changes the other', async () => {
    const app = composeApp({ orders: true, catalog: true });
    const orderId = await confirmedOrder(app, 3);
    for (const name of ['process', 'pack', 'ship', 'deliver']) {
      expect((await fulfil(app, orderId, name)).status).toBe(200);
    }
    expect(await level()).toEqual({ onHand: 7, reserved: 0 });
    const post = (name: string) =>
      send(app, `/orders/${orderId}/return/${name}`, { method: 'POST' });

    expect((await post('request')).status).toBe(200);
    // A manual adjustment between the request and the decision neither blocks nor is changed by the decision.
    expect((await adjust(app, 4)).status).toBe(201);
    expect(await level()).toEqual({ onHand: 11, reserved: 0 });
    const kindsBefore = await movementKinds();
    const approved = await post('approve');
    expect(approved.status).toBe(200);
    expect((await approved.json()).order).toMatchObject({
      status: 'delivered',
      returnStatus: 'approved',
    });
    expect(await level()).toEqual({ onHand: 11, reserved: 0 });
    expect(await movementKinds()).toEqual(kindsBefore);
    expect(kindsBefore).toEqual(['adjustment', 'deduct', 'reserve']);

    // Removing stock afterwards is not blocked by an approved return, which holds no reservation.
    expect((await adjust(app, -11)).status).toBe(201);
    expect(await level()).toEqual({ onHand: 0, reserved: 0 });
    expect((await post('approve')).status).toBe(200);
    expect(await level()).toEqual({ onHand: 0, reserved: 0 });
  });

  it('settles racing adjustments and return steps without losing stock or a decision', async () => {
    const app = composeApp({ orders: true, catalog: true });
    const orderId = await confirmedOrder(app, 2);
    for (const name of ['process', 'pack', 'ship', 'deliver']) {
      expect((await fulfil(app, orderId, name)).status).toBe(200);
    }
    const post = (name: string) =>
      send(app, `/orders/${orderId}/return/${name}`, { method: 'POST' });
    expect((await post('request')).status).toBe(200);
    const [approve, reject, first, second] = await Promise.all([
      post('approve'),
      post('reject'),
      adjust(app, 3),
      adjust(app, -2),
    ]);
    expect([approve.status, reject.status].sort()).toEqual([200, 422]);
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(await level()).toEqual({ onHand: 9, reserved: 0 });
    expect(await movementKinds()).toEqual(['adjustment', 'adjustment', 'deduct', 'reserve']);
  });

  it('keeps the return routes behind the order gate, whatever the catalog gate says', async () => {
    const closed = composeApp({ orders: false, catalog: true });
    const open = composeApp({ orders: true, catalog: false });
    const orderId = await confirmedOrder(open, 1);
    for (const name of ['process', 'pack', 'ship', 'deliver']) {
      expect((await fulfil(open, orderId, name)).status).toBe(200);
    }
    for (const name of ['request', 'approve', 'reject']) {
      expect(
        (await send(closed, `/orders/${orderId}/return/${name}`, { method: 'POST' })).status
      ).toBe(503);
    }
    expect((await send(open, `/orders/${orderId}/return/request`, { method: 'POST' })).status).toBe(
      200
    );
  });

  it('keeps the catalog gate independent of the order gate and refuses a member without products.write', async () => {
    const ordersOnly = composeApp({ orders: true, catalog: false });
    expect((await adjust(ordersOnly, 1)).status).toBe(503);
    expect((await confirmedOrder(ordersOnly, 2)).length).toBeGreaterThan(0);
    const catalogOnly = composeApp({ orders: false, catalog: true });
    expect((await adjust(catalogOnly, 1)).status).toBe(201);
    expect(
      (await send(catalogOnly, '/orders', { method: 'POST', key: 'k', body: {} })).status
    ).toBe(503);
    expect((await adjust(catalogOnly, 1, randomUUID(), agent)).status).toBe(403);
    expect(await level()).toEqual({ onHand: 11, reserved: 2 });
  });
});
