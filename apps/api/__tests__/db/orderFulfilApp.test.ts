import { randomUUID } from 'node:crypto';

import { WorkspaceRole } from '@repo/contracts';
import {
  customers,
  orderPaymentEntries,
  orders,
  productVariants,
  stockMovements,
  workspaceMembers,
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
  shipOrder,
} from '../../src/modules/orders/fulfilOrder';
import { getOrder, listOrders } from '../../src/modules/orders/readOrders';
import { createOrderRoutes } from '../../src/modules/orders/routes';
import { createOrderPaymentRoutes } from '../../src/modules/orderPayments';
import { recordLedgerEntry } from '../../src/modules/orderPayments/recordLedgerEntry';
import { createProduct } from '../../src/modules/productManagement/createProduct';
import { catalogWritePolicy } from '../../src/modules/productManagement/policy';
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
const STEPS = ['process', 'pack', 'ship', 'deliver'] as const;

describe('composed app: fulfilment progression over HTTP (real Postgres)', () => {
  let test: TestDatabase;
  let db: Database;
  let admin: CatalogActor;
  let agent: CatalogActor;
  let outsider: CatalogActor;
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
    outsider = await catalogTenant(db, WorkspaceRole.ADMIN);
    const { product } = await createProduct(
      db,
      {
        actor: admin,
        idempotencyKey: `fulfil-seed-${randomUUID()}`,
        input: productBody(),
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

  /** Builds the order and payment routes with the real services and the two write gates as given (they share one flag in production). */
  function composeApp(gates: { orders: boolean; payments?: boolean }) {
    const members = new Map(
      [
        [admin, WorkspaceRole.ADMIN],
        [agent, WorkspaceRole.AGENT],
        [outsider, WorkspaceRole.ADMIN],
      ].map(([actor, role]) => [(actor as CatalogActor).userId, { actor, role }] as const)
    );
    const getSessionUser = async (headers: Headers) => {
      const userId = headers.get('x-test-user');
      return userId ? { id: userId, name: 'Seller', role: 'user' } : null;
    };
    const findMembership = async (workspaceId: string, userId: string) => {
      const entry = members.get(userId);
      const actor = entry?.actor as CatalogActor | undefined;
      return actor && actor.workspaceId === workspaceId
        ? { memberId: actor.memberId, role: entry!.role as WorkspaceRole }
        : null;
    };
    return createApp({
      corsOrigins: [],
      authHandler: new Hono() as never,
      inboxRoutes: new Hono() as never,
      productRoutes: new Hono() as never,
      workspaceRoutes: new Hono() as never,
      orderRoutes: createOrderRoutes({
        getSessionUser,
        findMembership,
        createOrder: (request) => createManualOrder(db, request),
        createEnabled: gates.orders,
        listOrders: (request) => listOrders(db, request),
        readOrder: (request) => getOrder(db, request),
        confirmOrder: (request) => confirmOrder(db, request),
        cancelOrder: (request) => cancelOrder(db, request),
        processOrder: (request) => processOrder(db, request),
        packOrder: (request) => packOrder(db, request),
        shipOrder: (request) => shipOrder(db, request),
        deliverOrder: (request) => deliverOrder(db, request),
      }),
      orderPaymentRoutes: createOrderPaymentRoutes({
        getSessionUser,
        findMembership,
        recordLedgerEntry: (request) => recordLedgerEntry(db, request),
        writesEnabled: gates.payments ?? gates.orders,
      }),
    });
  }

  type App = ReturnType<typeof composeApp>;

  /** Sends a request to the admin's workspace as the agent unless another user is given. */
  function send(
    app: App,
    path: string,
    init: { method?: string; body?: unknown; key?: string; user?: CatalogActor } = {}
  ) {
    const headers: Record<string, string> = { 'x-test-user': (init.user ?? agent).userId };
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    if (init.key) headers['idempotency-key'] = init.key;
    return app.request(`/api/workspaces/${admin.workspaceId}${path}`, {
      method: init.method ?? 'GET',
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  }

  /** Creates one new order of the given quantity over HTTP and returns its id and total. */
  async function createNewOrder(app: App, quantity = 3) {
    const response = await send(app, '/orders', {
      method: 'POST',
      key: `fulfil-${randomUUID()}`,
      body: {
        customerId,
        lines: [{ variantId, quantity, discountMinor: 0 }],
        shippingMinor: 0,
        shippingAddress: ADDRESS,
      },
    });
    expect(response.status).toBe(201);
    const { order } = await response.json();
    return { orderId: order.id as string, totalMinor: order.totals.totalMinor as number };
  }

  /** Creates and confirms one order, reserving its stock. */
  async function createConfirmedOrder(app: App, quantity = 3) {
    const created = await createNewOrder(app, quantity);
    expect((await send(app, `/orders/${created.orderId}/confirm`, { method: 'POST' })).status).toBe(
      200
    );
    return created;
  }

  /** Posts one fulfilment step (or cancel) for an order. */
  function step(
    app: App,
    orderId: string,
    name: (typeof STEPS)[number] | 'cancel',
    user?: CatalogActor
  ) {
    return send(app, `/orders/${orderId}/${name}`, { method: 'POST', user });
  }

  /** Everything a fulfilment step may write: orders, stock, ledgers and payments, in a stable order. */
  async function snapshot() {
    return {
      orders: await db.select().from(orders).orderBy(asc(orders.orderSequence)),
      variants: await db.select().from(productVariants).orderBy(asc(productVariants.id)),
      movements: (await db.select().from(stockMovements)).map((row) => ({
        kind: row.kind,
        quantity: row.quantity,
        orderItemId: row.orderItemId,
      })),
      payments: await db.select().from(orderPaymentEntries),
    };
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

  it('walks confirmed, processing, packed, shipped, delivered, deducting stock exactly once at shipment', async () => {
    const app = composeApp({ orders: true });
    const { orderId } = await createConfirmedOrder(app, 3);
    expect(await level()).toEqual({ onHand: 10, reserved: 3 });

    const states: unknown[] = [];
    for (const name of STEPS) {
      const response = await step(app, orderId, name);
      expect(response.status).toBe(200);
      const { order } = await response.json();
      states.push([name, order.status, order.fulfilmentStatus]);
      expect(await level()).toEqual(
        name === 'ship' || name === 'deliver'
          ? { onHand: 7, reserved: 0 }
          : { onHand: 10, reserved: 3 }
      );
    }
    expect(states).toEqual([
      ['process', 'processing', 'unfulfilled'],
      ['pack', 'processing', 'packed'],
      ['ship', 'shipped', 'shipped'],
      ['deliver', 'delivered', 'delivered'],
    ]);
    expect(await movementKinds()).toEqual(['deduct', 'reserve']);
    const detail = await (await send(app, `/orders/${orderId}`)).json();
    expect(detail.order).toMatchObject({
      status: 'delivered',
      fulfilmentStatus: 'delivered',
      paymentStatus: 'unpaid',
      returnStatus: 'none',
    });
  });

  it('replays every step with 200 and writes nothing, so a repeated ship never deducts twice', async () => {
    const app = composeApp({ orders: true });
    const { orderId } = await createConfirmedOrder(app, 2);
    for (const name of STEPS) {
      const first = await step(app, orderId, name);
      expect(first.status).toBe(200);
      const before = await snapshot();
      const replay = await step(app, orderId, name);
      expect(replay.status).toBe(200);
      expect((await replay.json()).order).toEqual((await first.json()).order);
      expect(await snapshot()).toEqual(before);
    }
    expect(await level()).toEqual({ onHand: 8, reserved: 0 });
    expect(await movementKinds()).toEqual(['deduct', 'reserve']);
  });

  it('refuses every out-of-order step with 422 on status and writes nothing', async () => {
    const app = composeApp({ orders: true });
    const { orderId } = await createConfirmedOrder(app, 2);
    const refusals: [(typeof STEPS)[number], string][] = [
      ['pack', 'confirmed'],
      ['ship', 'confirmed'],
      ['deliver', 'confirmed'],
    ];
    for (const [name] of refusals) {
      const before = await snapshot();
      const response = await step(app, orderId, name);
      expect(response.status).toBe(422);
      expect((await response.json()).error.fields).toHaveProperty('status');
      expect(await snapshot()).toEqual(before);
    }
    await step(app, orderId, 'process');
    for (const name of ['ship', 'deliver'] as const) {
      const before = await snapshot();
      expect((await step(app, orderId, name)).status).toBe(422);
      expect(await snapshot()).toEqual(before);
    }
    await step(app, orderId, 'pack');
    expect((await step(app, orderId, 'deliver')).status).toBe(422);
    await step(app, orderId, 'ship');
    for (const name of ['process', 'pack'] as const) {
      const before = await snapshot();
      expect((await step(app, orderId, name)).status).toBe(422);
      expect(await snapshot()).toEqual(before);
    }
  });

  it('answers 503 for all four steps while the gate is off, even for a malformed id, and writes nothing', async () => {
    const open = composeApp({ orders: true });
    const { orderId } = await createConfirmedOrder(open, 2);
    await step(open, orderId, 'process');
    const before = await snapshot();
    const closed = composeApp({ orders: false });
    for (const name of STEPS) {
      expect((await step(closed, orderId, name)).status).toBe(503);
      expect((await send(closed, `/orders/not-a-uuid/${name}`, { method: 'POST' })).status).toBe(
        503
      );
    }
    expect((await send(closed, `/orders/${orderId}`)).status).toBe(200);
    expect(await snapshot()).toEqual(before);
    const [row] = await db.select().from(orders).where(eq(orders.id, orderId));
    expect(row).toMatchObject({ status: 'processing', fulfilmentStatus: 'unfulfilled' });
  });

  it('answers 401 and 404 before the gate and a malformed id with the same 404 as a missing order', async () => {
    const closed = composeApp({ orders: false });
    const open = composeApp({ orders: true });
    for (const name of STEPS) {
      const signedOut = await closed.request(
        `/api/workspaces/${admin.workspaceId}/orders/${randomUUID()}/${name}`,
        { method: 'POST' }
      );
      expect(signedOut.status).toBe(401);
      const stranger = await send(closed, `/orders/${randomUUID()}/${name}`, {
        method: 'POST',
        user: { ...outsider, workspaceId: randomUUID() },
      });
      expect(stranger.status).toBe(404);
      const missing = await step(open, randomUUID(), name);
      const malformed = await send(open, `/orders/not-a-uuid/${name}`, { method: 'POST' });
      expect(missing.status).toBe(404);
      expect(malformed.status).toBe(404);
      expect(await malformed.json()).toEqual(await missing.json());
    }
  });

  it('keeps the order gate and the payment gate independent of each other', async () => {
    const open = composeApp({ orders: true });
    const { orderId, totalMinor } = await createConfirmedOrder(open, 2);
    const pay = { amountMinor: Math.floor(totalMinor / 2), method: 'upi', reference: 'UPI-1' };
    const payOnly = composeApp({ orders: false, payments: true });
    expect((await step(payOnly, orderId, 'process')).status).toBe(503);
    const paid = await send(payOnly, `/orders/${orderId}/payments`, {
      method: 'POST',
      key: 'pay-1',
      body: pay,
    });
    expect(paid.status).toBe(201);
    const ordersOnly = composeApp({ orders: true, payments: false });
    expect((await step(ordersOnly, orderId, 'process')).status).toBe(200);
    const refused = await send(ordersOnly, `/orders/${orderId}/payments`, {
      method: 'POST',
      key: 'pay-2',
      body: pay,
    });
    expect(refused.status).toBe(503);
    expect(await db.select().from(orderPaymentEntries)).toHaveLength(1);
  });

  it('leaves payment status and the payment ledger untouched through every step', async () => {
    const app = composeApp({ orders: true });
    const { orderId, totalMinor } = await createConfirmedOrder(app, 2);
    const paid = await send(app, `/orders/${orderId}/payments`, {
      method: 'POST',
      key: 'pay-1',
      body: { amountMinor: Math.floor(totalMinor / 2), method: 'cash', reference: 'CASH-1' },
    });
    expect(paid.status).toBe(201);
    const ledgerBefore = await db.select().from(orderPaymentEntries);
    const [orderBefore] = await db.select().from(orders).where(eq(orders.id, orderId));
    expect(orderBefore!.paymentStatus).toBe('partially_paid');
    for (const name of STEPS) {
      expect((await step(app, orderId, name)).status).toBe(200);
      expect(await db.select().from(orderPaymentEntries)).toEqual(ledgerBefore);
      const [row] = await db.select().from(orders).where(eq(orders.id, orderId));
      expect(row!.paymentStatus).toBe('partially_paid');
    }
    const unpaid = await createConfirmedOrder(app, 1);
    for (const name of STEPS) {
      expect((await step(app, unpaid.orderId, name)).status).toBe(200);
    }
    const [shipped] = await db.select().from(orders).where(eq(orders.id, unpaid.orderId));
    expect(shipped).toMatchObject({ status: 'delivered', paymentStatus: 'unpaid' });
    expect(await db.select().from(orderPaymentEntries)).toHaveLength(1);
  });

  it('refuses every step on a cancelled order, and a refund after cancel still works independently', async () => {
    const app = composeApp({ orders: true });
    const { orderId, totalMinor } = await createConfirmedOrder(app, 2);
    await send(app, `/orders/${orderId}/payments`, {
      method: 'POST',
      key: 'pay-1',
      body: { amountMinor: totalMinor, method: 'upi', reference: 'UPI-1' },
    });
    expect((await step(app, orderId, 'process')).status).toBe(200);
    expect((await step(app, orderId, 'cancel')).status).toBe(200);
    expect(await level()).toEqual({ onHand: 10, reserved: 0 });
    const before = await snapshot();
    for (const name of STEPS) {
      const response = await step(app, orderId, name);
      expect(response.status).toBe(422);
      expect((await response.json()).error.fields).toHaveProperty('status');
    }
    expect(await snapshot()).toEqual(before);
    expect(await movementKinds()).toEqual(['release', 'reserve']);

    const refund = await send(app, `/orders/${orderId}/refunds`, {
      method: 'POST',
      key: 'refund-1',
      user: admin,
      body: { amountMinor: totalMinor, method: 'upi', reference: 'RF-1' },
    });
    expect(refund.status).toBe(201);
    const [row] = await db.select().from(orders).where(eq(orders.id, orderId));
    expect(row).toMatchObject({ status: 'cancelled', paymentStatus: 'refunded' });
    expect(await level()).toEqual({ onHand: 10, reserved: 0 });
  });

  it('refuses cancel once an order has shipped or been delivered, and keeps the deduction', async () => {
    const app = composeApp({ orders: true });
    const { orderId } = await createConfirmedOrder(app, 4);
    for (const name of ['process', 'pack', 'ship'] as const) {
      await step(app, orderId, name);
    }
    expect((await step(app, orderId, 'cancel')).status).toBe(422);
    expect(await level()).toEqual({ onHand: 6, reserved: 0 });
    await step(app, orderId, 'deliver');
    expect((await step(app, orderId, 'cancel')).status).toBe(422);
    expect(await level()).toEqual({ onHand: 6, reserved: 0 });
    expect(await movementKinds()).toEqual(['deduct', 'reserve']);
  });

  it('refuses a cross-tenant caller with 404 and a removed member with 403 on every step', async () => {
    const app = composeApp({ orders: true });
    const { orderId } = await createConfirmedOrder(app, 2);
    await step(app, orderId, 'process');
    await step(app, orderId, 'pack');
    const before = await snapshot();
    for (const name of STEPS) {
      expect((await step(app, orderId, name, outsider)).status).toBe(404);
    }
    await db
      .update(workspaceMembers)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMembers.id, agent.memberId));
    for (const name of STEPS) {
      expect((await step(app, orderId, name)).status).toBe(403);
    }
    expect(await snapshot()).toEqual(before);
  });

  it('ships a packed order exactly once when many ship requests arrive at the same moment', async () => {
    const app = composeApp({ orders: true });
    const { orderId } = await createConfirmedOrder(app, 3);
    await step(app, orderId, 'process');
    await step(app, orderId, 'pack');
    const responses = await Promise.all(
      Array.from({ length: 8 }, () => step(app, orderId, 'ship'))
    );
    expect(responses.map((response) => response.status)).toEqual(Array(8).fill(200));
    expect(await level()).toEqual({ onHand: 7, reserved: 0 });
    expect(await movementKinds()).toEqual(['deduct', 'reserve']);
  });

  it('lets exactly one of a concurrent pack and cancel win, then ships only what was packed', async () => {
    const app = composeApp({ orders: true });
    let packWins = 0;
    let cancelWins = 0;
    for (let round = 0; round < 8; round += 1) {
      const { orderId } = await createConfirmedOrder(app, 1);
      await step(app, orderId, 'process');
      const [packed, cancelled] = await Promise.all([
        step(app, orderId, 'pack'),
        step(app, orderId, 'cancel'),
      ]);
      expect([packed.status, cancelled.status].sort()).toEqual([200, 422]);
      const shipped = await step(app, orderId, 'ship');
      if (packed.status === 200) {
        packWins += 1;
        expect(shipped.status).toBe(200);
      } else {
        cancelWins += 1;
        expect(shipped.status).toBe(422);
      }
    }
    const kinds = await movementKinds();
    expect(kinds.filter((kind) => kind === 'deduct')).toHaveLength(packWins);
    expect(kinds.filter((kind) => kind === 'release')).toHaveLength(cancelWins);
    expect(kinds.filter((kind) => kind === 'reserve')).toHaveLength(8);
    expect(await level()).toEqual({ onHand: 10 - packWins, reserved: 0 });
  });

  it('deducts two orders competing for one variant exactly once each when they ship together', async () => {
    const app = composeApp({ orders: true });
    const first = await createConfirmedOrder(app, 6);
    const second = await createConfirmedOrder(app, 4);
    for (const { orderId } of [first, second]) {
      await step(app, orderId, 'process');
      await step(app, orderId, 'pack');
    }
    const responses = await Promise.all([
      step(app, first.orderId, 'ship'),
      step(app, second.orderId, 'ship'),
      step(app, first.orderId, 'ship'),
      step(app, second.orderId, 'ship'),
    ]);
    expect(responses.map((response) => response.status)).toEqual([200, 200, 200, 200]);
    expect(await level()).toEqual({ onHand: 0, reserved: 0 });
    expect((await movementKinds()).filter((kind) => kind === 'deduct')).toHaveLength(2);
  });
});
