import { randomUUID } from 'node:crypto';

import { WorkspaceRole } from '@repo/contracts';
import {
  customers,
  orderItems,
  orderPaymentEntries,
  orders,
  productVariants,
  stockMovements,
  workspaceMembers,
  type Database,
} from '@repo/database';
import { asc, eq, sql } from 'drizzle-orm';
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
import { createOrderPaymentRoutes } from '../../src/modules/orderPayments';
import { readPaymentHistory } from '../../src/modules/orderPayments/readPaymentHistory';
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
const ALL_STEPS = [...STEPS, 'unpack', 'return-to-origin'] as const;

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
      orderPaymentRoutes: createOrderPaymentRoutes({
        getSessionUser,
        findMembership,
        recordLedgerEntry: (request) => recordLedgerEntry(db, request),
        readPaymentHistory: (request) => readPaymentHistory(db, request),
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

  /** The stored version of an order, as a caller that just read it would see it. */
  async function versionOf(orderId: string): Promise<number> {
    const [row] = await db
      .select({ version: orders.version })
      .from(orders)
      .where(eq(orders.id, orderId));
    return row?.version ?? 1;
  }

  /** Posts one fulfilment step (or cancel); pack and unpack carry the version the caller saw, by default the current one. */
  async function step(
    app: App,
    orderId: string,
    name: (typeof ALL_STEPS)[number] | 'cancel',
    user?: CatalogActor,
    seenVersion?: number
  ) {
    const versioned = name === 'pack' || name === 'unpack';
    const body = versioned
      ? { expectedVersion: seenVersion ?? (await versionOf(orderId)) }
      : undefined;
    return send(app, `/orders/${orderId}/${name}`, { method: 'POST', user, body });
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
      const seen = await versionOf(orderId);
      const first = await step(app, orderId, name, undefined, seen);
      expect(first.status).toBe(200);
      const before = await snapshot();
      const replay = await step(app, orderId, name, undefined, seen);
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
    for (const name of ALL_STEPS) {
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
    for (const name of ALL_STEPS) {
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
      const malformed = await send(open, `/orders/not-a-uuid/${name}`, {
        method: 'POST',
        body: { expectedVersion: 1 },
      });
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
    for (const name of ALL_STEPS) {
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
    for (const name of ALL_STEPS) {
      expect((await step(app, orderId, name, outsider)).status).toBe(404);
    }
    await db
      .update(workspaceMembers)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMembers.id, agent.memberId));
    for (const name of ALL_STEPS) {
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
      const seen = await versionOf(orderId);
      const [packed, cancelled] = await Promise.all([
        step(app, orderId, 'pack', undefined, seen),
        step(app, orderId, 'cancel'),
      ]);
      // The loser of the race is refused deterministically: a pack that lost to the cancel is stale (409),
      // a cancel that lost to the pack finds a packed order (422).
      expect([packed.status, cancelled.status]).toEqual(
        packed.status === 200 ? [200, 422] : [409, 200]
      );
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

  /** Walks a fresh confirmed order up to the given step and returns it. */
  async function orderAt(app: App, upTo: (typeof ALL_STEPS)[number][], quantity = 3) {
    const created = await createConfirmedOrder(app, quantity);
    for (const name of upTo) {
      expect((await step(app, created.orderId, name)).status).toBe(200);
    }
    return created;
  }

  describe('unpack', () => {
    it('moves a packed order back to unfulfilled with no stock move, then lets it be packed and shipped again', async () => {
      const app = composeApp({ orders: true });
      const { orderId } = await orderAt(app, ['process', 'pack']);
      const before = await snapshot();
      const response = await step(app, orderId, 'unpack');
      expect(response.status).toBe(200);
      expect((await response.json()).order).toMatchObject({
        status: 'processing',
        fulfilmentStatus: 'unfulfilled',
      });
      expect(await level()).toEqual({ onHand: 10, reserved: 3 });
      const after = await snapshot();
      expect(after.movements).toEqual(before.movements);
      expect(after.variants).toEqual(before.variants);
      expect(after.payments).toEqual(before.payments);
      expect(await movementKinds()).toEqual(['reserve']);

      expect((await step(app, orderId, 'ship')).status).toBe(422);
      expect((await step(app, orderId, 'pack')).status).toBe(200);
      expect((await step(app, orderId, 'ship')).status).toBe(200);
      expect(await level()).toEqual({ onHand: 7, reserved: 0 });
      expect(await movementKinds()).toEqual(['deduct', 'reserve']);
    });

    it('replays with 200 and writes nothing, and a many-way concurrent unpack changes the order once', async () => {
      const app = composeApp({ orders: true });
      const { orderId } = await orderAt(app, ['process', 'pack']);
      const seen = await versionOf(orderId);
      const responses = await Promise.all(
        Array.from({ length: 6 }, () => step(app, orderId, 'unpack', undefined, seen))
      );
      expect(responses.map((response) => response.status)).toEqual(Array(6).fill(200));
      const [row] = await db.select().from(orders).where(eq(orders.id, orderId));
      expect(row).toMatchObject({ status: 'processing', fulfilmentStatus: 'unfulfilled' });
      const before = await snapshot();
      const replay = await step(app, orderId, 'unpack', undefined, seen);
      expect(replay.status).toBe(200);
      expect(await snapshot()).toEqual(before);
    });

    it('refuses a confirmed, shipped, rto, delivered or cancelled order with 422 and writes nothing', async () => {
      const app = composeApp({ orders: true });
      const confirmed = await orderAt(app, [], 1);
      const shipped = await orderAt(app, ['process', 'pack', 'ship'], 1);
      const returned = await orderAt(app, ['process', 'pack', 'ship', 'return-to-origin'], 1);
      const delivered = await orderAt(app, ['process', 'pack', 'ship', 'deliver'], 1);
      const cancelled = await orderAt(app, [], 1);
      await step(app, cancelled.orderId, 'cancel');
      const before = await snapshot();
      for (const { orderId } of [confirmed, shipped, returned, delivered, cancelled]) {
        const response = await step(app, orderId, 'unpack');
        expect(response.status).toBe(422);
        expect((await response.json()).error.fields).toHaveProperty('status');
      }
      expect(await snapshot()).toEqual(before);
    });

    it('leaves an unpacked order cancellable, releasing exactly its reservation', async () => {
      const app = composeApp({ orders: true });
      const { orderId } = await orderAt(app, ['process', 'pack']);
      expect((await step(app, orderId, 'cancel')).status).toBe(422);
      await step(app, orderId, 'unpack');
      expect((await step(app, orderId, 'cancel')).status).toBe(200);
      expect(await level()).toEqual({ onHand: 10, reserved: 0 });
      expect(await movementKinds()).toEqual(['release', 'reserve']);
    });

    it('leaves payments independent: a part payment stays as recorded', async () => {
      const app = composeApp({ orders: true });
      const { orderId, totalMinor } = await orderAt(app, ['process', 'pack']);
      await send(app, `/orders/${orderId}/payments`, {
        method: 'POST',
        key: 'pay-unpack',
        body: { amountMinor: Math.floor(totalMinor / 2), method: 'cash', reference: 'CASH-9' },
      });
      const ledger = await db.select().from(orderPaymentEntries);
      expect((await step(app, orderId, 'unpack')).status).toBe(200);
      expect(await db.select().from(orderPaymentEntries)).toEqual(ledger);
      const [row] = await db.select().from(orders).where(eq(orders.id, orderId));
      expect(row!.paymentStatus).toBe('partially_paid');
    });

    it('lets exactly one of a concurrent unpack and ship win and keeps stock consistent', async () => {
      const app = composeApp({ orders: true });
      let shipWins = 0;
      let unpackWins = 0;
      for (let round = 0; round < 8; round += 1) {
        const { orderId } = await orderAt(app, ['process', 'pack'], 1);
        const seen = await versionOf(orderId);
        const [unpacked, shipped] = await Promise.all([
          step(app, orderId, 'unpack', undefined, seen),
          step(app, orderId, 'ship'),
        ]);
        // A ship that lost to the unpack finds an unpacked order (422); an unpack that lost to the ship is stale (409).
        expect([unpacked.status, shipped.status]).toEqual(
          unpacked.status === 200 ? [200, 422] : [409, 200]
        );
        if (shipped.status === 200) shipWins += 1;
        else unpackWins += 1;
      }
      const kinds = await movementKinds();
      expect(kinds.filter((kind) => kind === 'deduct')).toHaveLength(shipWins);
      expect(kinds.filter((kind) => kind === 'reserve')).toHaveLength(8);
      expect(await level()).toEqual({ onHand: 10 - shipWins, reserved: unpackWins });
    });
  });

  describe('return to origin', () => {
    it('marks a shipped parcel rto with the order still shipped, the deduction kept and no restock, refund or return', async () => {
      const app = composeApp({ orders: true });
      const { orderId, totalMinor } = await orderAt(app, ['process', 'pack']);
      await send(app, `/orders/${orderId}/payments`, {
        method: 'POST',
        key: 'pay-rto',
        body: { amountMinor: totalMinor, method: 'upi', reference: 'UPI-RTO' },
      });
      await step(app, orderId, 'ship');
      const before = await snapshot();
      const response = await step(app, orderId, 'return-to-origin');
      expect(response.status).toBe(200);
      expect((await response.json()).order).toMatchObject({
        status: 'shipped',
        fulfilmentStatus: 'rto',
        returnStatus: 'none',
        paymentStatus: 'paid',
      });
      expect(await level()).toEqual({ onHand: 7, reserved: 0 });
      const after = await snapshot();
      expect(after.movements).toEqual(before.movements);
      expect(after.variants).toEqual(before.variants);
      expect(after.payments).toEqual(before.payments);
      expect(await movementKinds()).toEqual(['deduct', 'reserve']);
    });

    it('replays with 200 and writes nothing, and concurrent requests change the order once', async () => {
      const app = composeApp({ orders: true });
      const { orderId } = await orderAt(app, ['process', 'pack', 'ship']);
      const responses = await Promise.all(
        Array.from({ length: 6 }, () => step(app, orderId, 'return-to-origin'))
      );
      expect(responses.map((response) => response.status)).toEqual(Array(6).fill(200));
      const before = await snapshot();
      const replay = await step(app, orderId, 'return-to-origin');
      expect(replay.status).toBe(200);
      expect(await snapshot()).toEqual(before);
    });

    it('refuses an unshipped, delivered or cancelled order with 422 and writes nothing', async () => {
      const app = composeApp({ orders: true });
      const confirmed = await orderAt(app, [], 1);
      const processing = await orderAt(app, ['process'], 1);
      const packed = await orderAt(app, ['process', 'pack'], 1);
      const delivered = await orderAt(app, ['process', 'pack', 'ship', 'deliver'], 1);
      const cancelled = await orderAt(app, [], 1);
      await step(app, cancelled.orderId, 'cancel');
      const before = await snapshot();
      for (const { orderId } of [confirmed, processing, packed, delivered, cancelled]) {
        const response = await step(app, orderId, 'return-to-origin');
        expect(response.status).toBe(422);
        expect((await response.json()).error.fields).toHaveProperty('status');
      }
      expect(await snapshot()).toEqual(before);
    });

    it('is terminal for fulfilment: deliver, ship, pack, process, unpack and cancel are refused afterwards', async () => {
      const app = composeApp({ orders: true });
      const { orderId } = await orderAt(app, ['process', 'pack', 'ship', 'return-to-origin']);
      const before = await snapshot();
      for (const name of ['deliver', 'ship', 'pack', 'process', 'unpack', 'cancel'] as const) {
        expect((await step(app, orderId, name)).status).toBe(422);
      }
      expect(await snapshot()).toEqual(before);
      expect(await level()).toEqual({ onHand: 7, reserved: 0 });
    });

    it('lets exactly one of a concurrent deliver and return-to-origin win', async () => {
      const app = composeApp({ orders: true });
      let delivered = 0;
      let returned = 0;
      for (let round = 0; round < 8; round += 1) {
        const { orderId } = await orderAt(app, ['process', 'pack', 'ship'], 1);
        const [deliver, rto] = await Promise.all([
          step(app, orderId, 'deliver'),
          step(app, orderId, 'return-to-origin'),
        ]);
        expect([deliver.status, rto.status].sort()).toEqual([200, 422]);
        if (deliver.status === 200) delivered += 1;
        else returned += 1;
        const [row] = await db.select().from(orders).where(eq(orders.id, orderId));
        expect(row).toMatchObject(
          deliver.status === 200
            ? { status: 'delivered', fulfilmentStatus: 'delivered' }
            : { status: 'shipped', fulfilmentStatus: 'rto' }
        );
      }
      expect(delivered + returned).toBe(8);
      expect(await level()).toEqual({ onHand: 2, reserved: 0 });
      expect((await movementKinds()).filter((kind) => kind === 'deduct')).toHaveLength(8);
    });
  });

  describe('expected-version precondition on pack and unpack', () => {
    /** Posts pack or unpack with exactly the given raw body (no body when undefined). */
    function raw(app: App, orderId: string, name: 'pack' | 'unpack', body?: unknown) {
      return send(app, `/orders/${orderId}/${name}`, { method: 'POST', body });
    }

    /** Bumps the order version the way any other transition would, leaving every other column alone. */
    async function bumpVersion(orderId: string) {
      await db
        .update(orders)
        .set({ version: sql`${orders.version} + 1` })
        .where(eq(orders.id, orderId));
    }

    it('refuses a delayed first pack and a delayed first unpack after pack, unpack and repack, writing nothing', async () => {
      const app = composeApp({ orders: true });
      const { orderId } = await orderAt(app, ['process']);
      const first = await versionOf(orderId);
      expect((await step(app, orderId, 'pack', undefined, first)).status).toBe(200);
      expect((await step(app, orderId, 'unpack', undefined, first + 1)).status).toBe(200);

      // Unpacked: a delayed first pack (expects the version before the unpack) must not repack.
      let before = await snapshot();
      const latePack = await step(app, orderId, 'pack', undefined, first);
      expect(latePack.status).toBe(409);
      expect((await latePack.json()).error.code).toBe('order_version_conflict');
      expect(await snapshot()).toEqual(before);

      expect((await step(app, orderId, 'pack', undefined, first + 2)).status).toBe(200);
      expect(await versionOf(orderId)).toBe(first + 3);

      // Repacked: delayed first unpack and delayed first pack are both stale and neither undoes the repack.
      before = await snapshot();
      for (const [name, seen] of [
        ['unpack', first + 1],
        ['pack', first],
        ['unpack', first],
        ['pack', first + 1],
      ] as const) {
        const late = await step(app, orderId, name, undefined, seen);
        expect(late.status).toBe(409);
        expect((await late.json()).error.code).toBe('order_version_conflict');
      }
      expect(await snapshot()).toEqual(before);
      const [row] = await db.select().from(orders).where(eq(orders.id, orderId));
      expect(row).toMatchObject({
        status: 'processing',
        fulfilmentStatus: 'packed',
        version: first + 3,
      });

      // The exact retry of the latest move still replays, and the current version still works.
      expect((await step(app, orderId, 'pack', undefined, first + 2)).status).toBe(200);
      expect(await snapshot()).toEqual(before);
      expect((await step(app, orderId, 'unpack', undefined, first + 3)).status).toBe(200);
    });

    it('treats a duplicate request at the current version as one move, however many arrive together', async () => {
      const app = composeApp({ orders: true });
      const { orderId } = await orderAt(app, ['process']);
      const seenPack = await versionOf(orderId);
      const packs = await Promise.all(
        Array.from({ length: 6 }, () => step(app, orderId, 'pack', undefined, seenPack))
      );
      expect(packs.map((response) => response.status)).toEqual(Array(6).fill(200));
      expect(await versionOf(orderId)).toBe(seenPack + 1);

      const unpacks = await Promise.all(
        Array.from({ length: 6 }, () => step(app, orderId, 'unpack', undefined, seenPack + 1))
      );
      expect(unpacks.map((response) => response.status)).toEqual(Array(6).fill(200));
      expect(await versionOf(orderId)).toBe(seenPack + 2);
      expect(await movementKinds()).toEqual(['reserve']);
    });

    it('refuses a stale request when an unrelated change bumped the version, and does not apply it later', async () => {
      const app = composeApp({ orders: true });
      const { orderId } = await orderAt(app, ['process']);
      const seen = await versionOf(orderId);
      await bumpVersion(orderId);
      let before = await snapshot();
      const stalePack = await step(app, orderId, 'pack', undefined, seen);
      expect(stalePack.status).toBe(409);
      expect(await snapshot()).toEqual(before);

      expect((await step(app, orderId, 'pack', undefined, seen + 1)).status).toBe(200);
      await bumpVersion(orderId);
      before = await snapshot();
      expect((await step(app, orderId, 'unpack', undefined, seen + 1)).status).toBe(409);
      // Even the replay of the pack that already happened is stale once something else moved the order.
      expect((await step(app, orderId, 'pack', undefined, seen + 1)).status).toBe(409);
      expect(await snapshot()).toEqual(before);
      expect((await step(app, orderId, 'unpack', undefined, seen + 3)).status).toBe(200);
    });

    it('is not blocked or bumped by a payment, which does not change the order version', async () => {
      const app = composeApp({ orders: true });
      const { orderId, totalMinor } = await orderAt(app, ['process']);
      const seen = await versionOf(orderId);
      const paid = await send(app, `/orders/${orderId}/payments`, {
        method: 'POST',
        key: 'pay-aba',
        body: { amountMinor: Math.floor(totalMinor / 2), method: 'cash', reference: 'CASH-ABA' },
      });
      expect(paid.status).toBe(201);
      expect(await versionOf(orderId)).toBe(seen);
      expect((await step(app, orderId, 'pack', undefined, seen)).status).toBe(200);
    });

    it('rejects a missing, malformed or extra expectedVersion before touching the order', async () => {
      const app = composeApp({ orders: true });
      const { orderId } = await orderAt(app, ['process', 'pack']);
      const before = await snapshot();
      for (const name of ['pack', 'unpack'] as const) {
        expect((await raw(app, orderId, name)).status).toBe(400);
        const missing = await raw(app, orderId, name, {});
        expect(missing.status).toBe(422);
        expect((await missing.json()).error.code).toBe('validation_failed');
        for (const bad of [0, -1, 1.5, '3', null, Number.MAX_SAFE_INTEGER + 2, true]) {
          expect((await raw(app, orderId, name, { expectedVersion: bad })).status).toBe(422);
        }
        const extra = await raw(app, orderId, name, { expectedVersion: 1, status: 'packed' });
        expect(extra.status).toBe(422);
      }
      expect(await snapshot()).toEqual(before);
    });

    it('keeps the default-off gate in front of the body: 503 with no body, a bad body or a good one', async () => {
      const closed = composeApp({ orders: false });
      const open = composeApp({ orders: true });
      const { orderId } = await orderAt(open, ['process', 'pack']);
      const before = await snapshot();
      for (const name of ['pack', 'unpack'] as const) {
        expect((await raw(closed, orderId, name)).status).toBe(503);
        expect((await raw(closed, orderId, name, {})).status).toBe(503);
        expect((await raw(closed, orderId, name, { expectedVersion: 'x' })).status).toBe(503);
        const good = { expectedVersion: await versionOf(orderId) };
        expect((await raw(closed, orderId, name, good)).status).toBe(503);
      }
      expect(await snapshot()).toEqual(before);
    });
  });

  describe('return request, approval and rejection', () => {
    const RETURN_STEPS = ['request', 'approve', 'reject'] as const;
    const DELIVERED = ['process', 'pack', 'ship', 'deliver'] as const;
    const RTO = ['process', 'pack', 'ship', 'return-to-origin'] as const;

    /** Posts one return step as the given user (the agent by default). */
    function ret(
      app: App,
      orderId: string,
      name: (typeof RETURN_STEPS)[number],
      user?: CatalogActor
    ) {
      return send(app, `/orders/${orderId}/return/${name}`, { method: 'POST', user });
    }

    /** The stored return status and the independent states beside it. */
    async function states(orderId: string) {
      const [row] = await db.select().from(orders).where(eq(orders.id, orderId));
      return {
        status: row!.status,
        fulfilmentStatus: row!.fulfilmentStatus,
        returnStatus: row!.returnStatus,
        paymentStatus: row!.paymentStatus,
        version: row!.version,
      };
    }

    it.each([
      ['delivered', DELIVERED, { status: 'delivered', fulfilmentStatus: 'delivered' }],
      ['returned to origin', RTO, { status: 'shipped', fulfilmentStatus: 'rto' }],
    ] as const)(
      'requests and approves a return on a %s order, changing only the return status and version',
      async (_label, path, parcel) => {
        const app = composeApp({ orders: true });
        const { orderId } = await orderAt(app, [...path]);
        const before = await snapshot();
        const stockBefore = await level();
        const v0 = await versionOf(orderId);

        const requested = await ret(app, orderId, 'request');
        expect(requested.status).toBe(200);
        expect((await requested.json()).order).toMatchObject({
          ...parcel,
          returnStatus: 'requested',
          version: v0 + 1,
        });
        const approved = await ret(app, orderId, 'approve');
        expect(approved.status).toBe(200);
        expect((await approved.json()).order).toMatchObject({
          ...parcel,
          returnStatus: 'approved',
          version: v0 + 2,
        });

        expect(await states(orderId)).toMatchObject({ ...parcel, returnStatus: 'approved' });
        const after = await snapshot();
        expect(after.variants).toEqual(before.variants);
        expect(after.movements).toEqual(before.movements);
        expect(after.payments).toEqual(before.payments);
        expect(await level()).toEqual(stockBefore);
        expect(await movementKinds()).toEqual(['deduct', 'reserve']);
        const detail = await send(app, `/orders/${orderId}`);
        expect((await detail.json()).order.returnStatus).toBe('approved');
      }
    );

    it('rejects a requested return terminally: nothing can decide or re-request it afterwards', async () => {
      const app = composeApp({ orders: true });
      const { orderId } = await orderAt(app, [...DELIVERED]);
      expect((await ret(app, orderId, 'request')).status).toBe(200);
      expect((await ret(app, orderId, 'reject')).status).toBe(200);
      const before = await snapshot();
      for (const name of ['approve', 'request'] as const) {
        const response = await ret(app, orderId, name);
        expect(response.status).toBe(422);
        expect((await response.json()).error.fields).toHaveProperty('returnStatus');
      }
      expect((await ret(app, orderId, 'reject')).status).toBe(200);
      expect(await snapshot()).toEqual(before);
      expect((await states(orderId)).returnStatus).toBe('rejected');
    });

    it('refuses to reject an approved return and never lets a late retry re-apply an earlier step', async () => {
      const app = composeApp({ orders: true });
      const { orderId } = await orderAt(app, [...DELIVERED]);
      await ret(app, orderId, 'request');
      await ret(app, orderId, 'approve');
      const before = await snapshot();
      for (const name of ['reject', 'request'] as const) {
        expect((await ret(app, orderId, name)).status).toBe(422);
      }
      expect(await snapshot()).toEqual(before);
      expect((await states(orderId)).returnStatus).toBe('approved');
    });

    it('replays every step with 200 and writes nothing, not even the version', async () => {
      const app = composeApp({ orders: true });
      const requested = await orderAt(app, [...DELIVERED]);
      await ret(app, requested.orderId, 'request');
      const rejected = await orderAt(app, [...DELIVERED], 1);
      await ret(app, rejected.orderId, 'request');
      await ret(app, rejected.orderId, 'reject');
      const approved = await orderAt(app, [...DELIVERED], 1);
      await ret(app, approved.orderId, 'request');
      await ret(app, approved.orderId, 'approve');
      const before = await snapshot();
      expect((await ret(app, requested.orderId, 'request')).status).toBe(200);
      expect((await ret(app, rejected.orderId, 'reject')).status).toBe(200);
      expect((await ret(app, approved.orderId, 'approve')).status).toBe(200);
      expect(await snapshot()).toEqual(before);
    });

    it('refuses a decision with no request, and a request on an order that was never delivered, writing nothing', async () => {
      const app = composeApp({ orders: true });
      const delivered = await orderAt(app, [...DELIVERED], 1);
      const confirmed = await orderAt(app, [], 1);
      const packed = await orderAt(app, ['process', 'pack'], 1);
      const shipped = await orderAt(app, ['process', 'pack', 'ship'], 1);
      const cancelled = await orderAt(app, [], 1);
      await step(app, cancelled.orderId, 'cancel');
      const before = await snapshot();
      for (const { orderId } of [confirmed, packed, shipped, cancelled]) {
        const response = await ret(app, orderId, 'request');
        expect(response.status).toBe(422);
        expect((await response.json()).error.fields).toHaveProperty('returnStatus');
      }
      for (const name of ['approve', 'reject'] as const) {
        for (const { orderId } of [delivered, confirmed, packed, shipped, cancelled]) {
          expect((await ret(app, orderId, name)).status).toBe(422);
        }
      }
      expect(await snapshot()).toEqual(before);
    });

    it('answers 503 for all three steps while the gate is off, even for a malformed id, and writes nothing', async () => {
      const closed = composeApp({ orders: false });
      const open = composeApp({ orders: true });
      const { orderId } = await orderAt(open, [...DELIVERED], 1);
      await ret(open, orderId, 'request');
      const before = await snapshot();
      for (const name of RETURN_STEPS) {
        expect((await ret(closed, orderId, name)).status).toBe(503);
        expect(
          (await send(closed, `/orders/not-a-uuid/return/${name}`, { method: 'POST' })).status
        ).toBe(503);
      }
      expect(await snapshot()).toEqual(before);
    });

    it('answers 401 and a foreign workspace 404 before the gate, and a malformed id with the missing-order 404', async () => {
      const closed = composeApp({ orders: false });
      const open = composeApp({ orders: true });
      for (const name of RETURN_STEPS) {
        const signedOut = await closed.request(
          `/api/workspaces/${admin.workspaceId}/orders/${randomUUID()}/return/${name}`,
          { method: 'POST' }
        );
        expect(signedOut.status).toBe(401);
        expect((await ret(closed, randomUUID(), name, outsider)).status).toBe(404);
        const missing = await ret(open, randomUUID(), name);
        const malformed = await send(open, `/orders/not-a-uuid/return/${name}`, { method: 'POST' });
        expect(missing.status).toBe(404);
        expect(malformed.status).toBe(404);
        expect(await malformed.json()).toEqual(await missing.json());
      }
    });

    it('refuses a cross-tenant caller with 404 and a removed member with 403, writing nothing', async () => {
      const app = composeApp({ orders: true });
      const { orderId } = await orderAt(app, [...DELIVERED], 1);
      await ret(app, orderId, 'request');
      const before = await snapshot();
      for (const name of RETURN_STEPS) {
        expect((await ret(app, orderId, name, outsider)).status).toBe(404);
      }
      await db
        .update(workspaceMembers)
        .set({ removedAt: new Date() })
        .where(eq(workspaceMembers.id, agent.memberId));
      for (const name of RETURN_STEPS) {
        expect((await ret(app, orderId, name)).status).toBe(403);
      }
      expect(await snapshot()).toEqual(before);
    });

    it('lets exactly one of a concurrent approve and reject win, and the loser is refused', async () => {
      const app = composeApp({ orders: true });
      let approvals = 0;
      let rejections = 0;
      for (let round = 0; round < 6; round += 1) {
        const { orderId } = await orderAt(app, [...DELIVERED], 1);
        await ret(app, orderId, 'request');
        const [approved, rejected] = await Promise.all([
          ret(app, orderId, 'approve'),
          ret(app, orderId, 'reject'),
        ]);
        expect([approved.status, rejected.status].sort()).toEqual([200, 422]);
        const expected = approved.status === 200 ? 'approved' : 'rejected';
        if (approved.status === 200) approvals += 1;
        else rejections += 1;
        expect((await states(orderId)).returnStatus).toBe(expected);
      }
      expect(approvals + rejections).toBe(6);
      expect(await level()).toEqual({ onHand: 4, reserved: 0 });
    });

    it('moves the order once when many identical requests or approvals arrive together', async () => {
      const app = composeApp({ orders: true });
      const { orderId } = await orderAt(app, [...DELIVERED], 1);
      const v0 = await versionOf(orderId);
      const requests = await Promise.all(
        Array.from({ length: 6 }, () => ret(app, orderId, 'request'))
      );
      expect(requests.map((response) => response.status)).toEqual(Array(6).fill(200));
      expect(await versionOf(orderId)).toBe(v0 + 1);
      const approvals = await Promise.all(
        Array.from({ length: 6 }, () => ret(app, orderId, 'approve'))
      );
      expect(approvals.map((response) => response.status)).toEqual(Array(6).fill(200));
      expect(await versionOf(orderId)).toBe(v0 + 2);
    });

    it('leaves payments independent in both directions and never refunds or restocks', async () => {
      const app = composeApp({ orders: true });
      const { orderId, totalMinor } = await orderAt(app, [...DELIVERED]);
      const half = Math.floor(totalMinor / 2);
      const pay = (key: string, amountMinor: number) =>
        send(app, `/orders/${orderId}/payments`, {
          method: 'POST',
          key,
          body: { amountMinor, method: 'cash', reference: key.toUpperCase() },
        });
      expect((await pay('pay-ret-1', half)).status).toBe(201);
      await ret(app, orderId, 'request');
      const afterRequest = await states(orderId);
      expect(afterRequest.paymentStatus).toBe('partially_paid');
      // A payment between the request and the decision neither blocks nor is changed by the decision.
      expect((await pay('pay-ret-2', totalMinor - half)).status).toBe(201);
      const versionBeforeDecision = await versionOf(orderId);
      expect(versionBeforeDecision).toBe(afterRequest.version);
      const ledger = await db.select().from(orderPaymentEntries);
      expect((await ret(app, orderId, 'approve')).status).toBe(200);
      expect(await db.select().from(orderPaymentEntries)).toEqual(ledger);
      expect(ledger.every((entry) => entry.kind === 'payment')).toBe(true);
      expect((await states(orderId)).paymentStatus).toBe('paid');
      expect(await level()).toEqual({ onHand: 7, reserved: 0 });
      expect(await movementKinds()).toEqual(['deduct', 'reserve']);
    });
  });

  describe('return receipt and close', () => {
    type ReturnStep = 'request' | 'approve' | 'reject' | 'receive' | 'close';
    const DELIVERED = ['process', 'pack', 'ship', 'deliver'] as const;
    const RTO = ['process', 'pack', 'ship', 'return-to-origin'] as const;

    /** Posts one return step as the given user (the agent by default). */
    function ret(app: App, orderId: string, name: ReturnStep, user?: CatalogActor) {
      return send(app, `/orders/${orderId}/return/${name}`, { method: 'POST', user });
    }

    /** Runs the given return steps in order, each expected to succeed. */
    async function walk(app: App, orderId: string, names: readonly ReturnStep[]) {
      for (const name of names) {
        expect((await ret(app, orderId, name)).status).toBe(200);
      }
    }

    /** The stored order and return states and version. */
    async function states(orderId: string) {
      const [row] = await db.select().from(orders).where(eq(orders.id, orderId));
      return {
        status: row!.status,
        fulfilmentStatus: row!.fulfilmentStatus,
        returnStatus: row!.returnStatus,
        paymentStatus: row!.paymentStatus,
        version: row!.version,
      };
    }

    it.each([
      ['delivered', DELIVERED, { status: 'delivered', fulfilmentStatus: 'delivered' }],
      ['returned to origin', RTO, { status: 'shipped', fulfilmentStatus: 'rto' }],
    ] as const)(
      'receives and closes the return on a %s order without restock, refund or a changed order status',
      async (_label, path, parcel) => {
        const app = composeApp({ orders: true });
        const { orderId } = await orderAt(app, [...path]);
        await walk(app, orderId, ['request', 'approve']);
        const before = await snapshot();
        const stockBefore = await level();
        const v0 = await versionOf(orderId);

        const received = await ret(app, orderId, 'receive');
        expect(received.status).toBe(200);
        expect((await received.json()).order).toMatchObject({
          ...parcel,
          returnStatus: 'received',
          version: v0 + 1,
        });
        const closed = await ret(app, orderId, 'close');
        expect(closed.status).toBe(200);
        expect((await closed.json()).order).toMatchObject({
          ...parcel,
          returnStatus: 'closed',
          version: v0 + 2,
        });

        expect(await states(orderId)).toMatchObject({ ...parcel, returnStatus: 'closed' });
        const after = await snapshot();
        expect(after.variants).toEqual(before.variants);
        expect(after.movements).toEqual(before.movements);
        expect(after.payments).toEqual(before.payments);
        expect(await level()).toEqual(stockBefore);
        expect(await movementKinds()).toEqual(['deduct', 'reserve']);
      }
    );

    it('leaves the order open to payments and refunds and never marks it returned or refunded', async () => {
      const app = composeApp({ orders: true });
      const { orderId, totalMinor } = await orderAt(app, [...DELIVERED]);
      const half = Math.floor(totalMinor / 2);
      const pay = (key: string, amountMinor: number, path = 'payments') =>
        send(app, `/orders/${orderId}/${path}`, {
          method: 'POST',
          key,
          body: { amountMinor, method: 'cash', reference: key.toUpperCase() },
        });
      expect((await pay('pay-rc-1', half)).status).toBe(201);
      await walk(app, orderId, ['request', 'approve', 'receive']);
      // The order is not terminal after receipt, so a payment is still accepted and does not block the close.
      expect((await pay('pay-rc-2', totalMinor - half)).status).toBe(201);
      const ledger = await db.select().from(orderPaymentEntries);
      expect((await ret(app, orderId, 'close')).status).toBe(200);
      expect(await db.select().from(orderPaymentEntries)).toEqual(ledger);
      expect(ledger.every((entry) => entry.kind === 'payment')).toBe(true);
      expect(await states(orderId)).toMatchObject({
        status: 'delivered',
        paymentStatus: 'paid',
        returnStatus: 'closed',
      });
    });

    it('refuses a receipt or close in any other return status and on any unreturnable order, writing nothing', async () => {
      const app = composeApp({ orders: true });
      const none = await orderAt(app, [...DELIVERED], 1);
      const requested = await orderAt(app, [...DELIVERED], 1);
      await walk(app, requested.orderId, ['request']);
      const approved = await orderAt(app, [...DELIVERED], 1);
      await walk(app, approved.orderId, ['request', 'approve']);
      const rejected = await orderAt(app, [...DELIVERED], 1);
      await walk(app, rejected.orderId, ['request', 'reject']);
      const closed = await orderAt(app, [...DELIVERED], 1);
      await walk(app, closed.orderId, ['request', 'approve', 'receive', 'close']);
      const shipped = await orderAt(app, ['process', 'pack', 'ship'], 1);
      const cancelled = await orderAt(app, [], 1);
      await step(app, cancelled.orderId, 'cancel');
      const before = await snapshot();
      const cases: [ReturnStep, string[]][] = [
        [
          'receive',
          [none, requested, rejected, closed, shipped, cancelled].map(({ orderId }) => orderId),
        ],
        [
          'close',
          [none, requested, approved, rejected, shipped, cancelled].map(({ orderId }) => orderId),
        ],
      ];
      for (const [name, ids] of cases) {
        for (const orderId of ids) {
          const response = await ret(app, orderId, name);
          expect(response.status).toBe(422);
          expect((await response.json()).error.fields).toHaveProperty('returnStatus');
        }
      }
      expect(await snapshot()).toEqual(before);
    });

    it('replays the latest step with 200 writing nothing, and refuses a late retry of any earlier step', async () => {
      const app = composeApp({ orders: true });
      const { orderId } = await orderAt(app, [...DELIVERED]);
      await walk(app, orderId, ['request', 'approve', 'receive']);
      let before = await snapshot();
      expect((await ret(app, orderId, 'receive')).status).toBe(200);
      expect(await snapshot()).toEqual(before);
      // A late retry of the approval or request after the receipt is a different state, so it is refused, never re-applied.
      for (const name of ['approve', 'request', 'reject'] as const) {
        expect((await ret(app, orderId, name)).status).toBe(422);
      }
      expect(await snapshot()).toEqual(before);

      expect((await ret(app, orderId, 'close')).status).toBe(200);
      before = await snapshot();
      expect((await ret(app, orderId, 'close')).status).toBe(200);
      for (const name of ['receive', 'approve', 'request', 'reject'] as const) {
        expect((await ret(app, orderId, name)).status).toBe(422);
      }
      expect(await snapshot()).toEqual(before);
      expect((await states(orderId)).returnStatus).toBe('closed');
    });

    it('answers 503 for receive and close while the gate is off, even for a malformed id, and writes nothing', async () => {
      const closed = composeApp({ orders: false });
      const open = composeApp({ orders: true });
      const { orderId } = await orderAt(open, [...DELIVERED], 1);
      await walk(open, orderId, ['request', 'approve']);
      const before = await snapshot();
      for (const name of ['receive', 'close'] as const) {
        expect((await ret(closed, orderId, name)).status).toBe(503);
        expect(
          (await send(closed, `/orders/not-a-uuid/return/${name}`, { method: 'POST' })).status
        ).toBe(503);
        const signedOut = await closed.request(
          `/api/workspaces/${admin.workspaceId}/orders/${orderId}/return/${name}`,
          { method: 'POST' }
        );
        expect(signedOut.status).toBe(401);
        expect((await ret(closed, randomUUID(), name, outsider)).status).toBe(404);
        const missing = await ret(open, randomUUID(), name);
        const malformed = await send(open, `/orders/not-a-uuid/return/${name}`, { method: 'POST' });
        expect(missing.status).toBe(404);
        expect(await malformed.json()).toEqual(await missing.json());
      }
      expect(await snapshot()).toEqual(before);
    });

    it('refuses a cross-tenant caller with 404 and a removed member with 403, writing nothing', async () => {
      const app = composeApp({ orders: true });
      const { orderId } = await orderAt(app, [...DELIVERED], 1);
      await walk(app, orderId, ['request', 'approve', 'receive']);
      const before = await snapshot();
      for (const name of ['receive', 'close'] as const) {
        expect((await ret(app, orderId, name, outsider)).status).toBe(404);
      }
      await db
        .update(workspaceMembers)
        .set({ removedAt: new Date() })
        .where(eq(workspaceMembers.id, agent.memberId));
      for (const name of ['receive', 'close'] as const) {
        expect((await ret(app, orderId, name)).status).toBe(403);
      }
      expect(await snapshot()).toEqual(before);
      // An admin who is still an active member can carry on, so the refusal was about the actor, not the order.
      expect((await ret(app, orderId, 'close', admin)).status).toBe(200);
    });

    it('moves the order once when many identical receipts or closes arrive together', async () => {
      const app = composeApp({ orders: true });
      const { orderId } = await orderAt(app, [...DELIVERED], 1);
      await walk(app, orderId, ['request', 'approve']);
      const v0 = await versionOf(orderId);
      const receipts = await Promise.all(
        Array.from({ length: 6 }, () => ret(app, orderId, 'receive'))
      );
      expect(receipts.map((response) => response.status)).toEqual(Array(6).fill(200));
      expect(await versionOf(orderId)).toBe(v0 + 1);
      const closes = await Promise.all(Array.from({ length: 6 }, () => ret(app, orderId, 'close')));
      expect(closes.map((response) => response.status)).toEqual(Array(6).fill(200));
      expect(await versionOf(orderId)).toBe(v0 + 2);
    });

    it('settles a racing receive and close on an approved return consistently, and a racing reject loses to the approval', async () => {
      const app = composeApp({ orders: true });
      for (let round = 0; round < 6; round += 1) {
        const { orderId } = await orderAt(app, [...DELIVERED], 1);
        await walk(app, orderId, ['request', 'approve']);
        const v0 = await versionOf(orderId);
        const [received, closed, rejected] = await Promise.all([
          ret(app, orderId, 'receive'),
          ret(app, orderId, 'close'),
          ret(app, orderId, 'reject'),
        ]);
        // Reject can never win once approved; close succeeds only when it runs after the receipt.
        expect(rejected.status).toBe(422);
        expect(received.status).toBe(200);
        expect([200, 422]).toContain(closed.status);
        const final = await states(orderId);
        expect(final.returnStatus).toBe(closed.status === 200 ? 'closed' : 'received');
        expect(final.version).toBe(v0 + (closed.status === 200 ? 2 : 1));
      }
      expect(await level()).toEqual({ onHand: 4, reserved: 0 });
      expect(await movementKinds()).toEqual(
        Array(6).fill('deduct').concat(Array(6).fill('reserve'))
      );
    });
  });

  describe('inspected return restock', () => {
    type ReturnStep = 'request' | 'approve' | 'reject' | 'receive' | 'close';
    const DELIVERED = ['process', 'pack', 'ship', 'deliver'] as const;
    const RTO = ['process', 'pack', 'ship', 'return-to-origin'] as const;

    /** Posts one return step as the given user (the agent by default). */
    function ret(app: App, orderId: string, name: ReturnStep, user?: CatalogActor) {
      return send(app, `/orders/${orderId}/return/${name}`, { method: 'POST', user });
    }

    /** Runs the given return steps in order, each expected to succeed. */
    async function walk(app: App, orderId: string, names: readonly ReturnStep[]) {
      for (const name of names) {
        expect((await ret(app, orderId, name)).status).toBe(200);
      }
    }

    /** The order's single line id. */
    async function lineOf(orderId: string): Promise<string> {
      const [row] = await db.select().from(orderItems).where(eq(orderItems.orderId, orderId));
      return row!.id;
    }

    /** Posts a restock of the given lines, with a raw body when one is given instead. */
    function restock(
      app: App,
      orderId: string,
      lines: { orderItemId: string; quantity: number }[],
      user?: CatalogActor
    ) {
      return send(app, `/orders/${orderId}/return/restock`, {
        method: 'POST',
        user,
        body: { lines },
      });
    }

    /** A delivered (or rto) order of the given quantity whose return has been received. */
    async function receivedReturn(
      app: App,
      quantity: number,
      path: readonly (typeof ALL_STEPS)[number][] = DELIVERED
    ) {
      const { orderId } = await orderAt(app, [...path], quantity);
      await walk(app, orderId, ['request', 'approve', 'receive']);
      return { orderId, lineId: await lineOf(orderId) };
    }

    /** The stored order states and version. */
    async function states(orderId: string) {
      const [row] = await db.select().from(orders).where(eq(orders.id, orderId));
      return {
        status: row!.status,
        fulfilmentStatus: row!.fulfilmentStatus,
        returnStatus: row!.returnStatus,
        paymentStatus: row!.paymentStatus,
        version: row!.version,
      };
    }

    it.each([
      ['delivered', DELIVERED, { status: 'delivered', fulfilmentStatus: 'delivered' }],
      ['returned to origin', RTO, { status: 'shipped', fulfilmentStatus: 'rto' }],
    ] as const)(
      'puts inspected goods of a %s order back on the shelf, whole then nothing more',
      async (_label, path, parcel) => {
        const app = composeApp({ orders: true });
        const { orderId, lineId } = await receivedReturn(app, 3, path);
        expect(await level()).toEqual({ onHand: 7, reserved: 0 });
        const before = await states(orderId);
        const payments = await db.select().from(orderPaymentEntries);

        const response = await restock(app, orderId, [{ orderItemId: lineId, quantity: 3 }]);
        expect(response.status).toBe(200);
        const body = await response.json();
        expect(body.restocked).toEqual([{ orderItemId: lineId, quantity: 3 }]);
        expect(body.order).toMatchObject({ ...parcel, returnStatus: 'received' });

        expect(await level()).toEqual({ onHand: 10, reserved: 0 });
        expect(await movementKinds()).toEqual(['deduct', 'reserve', 'restock']);
        const [row] = await db
          .select()
          .from(stockMovements)
          .where(eq(stockMovements.kind, 'restock'));
        expect(row).toMatchObject({ orderItemId: lineId, quantity: 3, inspected: true });
        expect(row!.createdByMemberId).toBe(agent.memberId);
        expect(await states(orderId)).toEqual(before);
        expect(await db.select().from(orderPaymentEntries)).toEqual(payments);
      }
    );

    it('restocks a partial quantity once, replays it exactly, and refuses a different quantity or more', async () => {
      const app = composeApp({ orders: true });
      const { orderId, lineId } = await receivedReturn(app, 4);
      expect((await restock(app, orderId, [{ orderItemId: lineId, quantity: 5 }])).status).toBe(
        422
      );
      expect(
        (await restock(app, orderId, [{ orderItemId: randomUUID(), quantity: 1 }])).status
      ).toBe(422);
      expect(await movementKinds()).toEqual(['deduct', 'reserve']);

      expect((await restock(app, orderId, [{ orderItemId: lineId, quantity: 1 }])).status).toBe(
        200
      );
      const before = await snapshot();
      const replay = await restock(app, orderId, [{ orderItemId: lineId, quantity: 1 }]);
      expect(replay.status).toBe(200);
      expect(await snapshot()).toEqual(before);
      for (const quantity of [2, 4]) {
        const mismatch = await restock(app, orderId, [{ orderItemId: lineId, quantity }]);
        expect(mismatch.status).toBe(409);
        expect((await mismatch.json()).error.code).toBe('idempotency_conflict');
      }
      expect(await snapshot()).toEqual(before);
      expect(await level()).toEqual({ onHand: 7, reserved: 0 });
    });

    it('keeps replays of every earlier and later step safe after a restock, and still lets the return close', async () => {
      const app = composeApp({ orders: true });
      const { orderId, lineId } = await receivedReturn(app, 2);
      expect((await restock(app, orderId, [{ orderItemId: lineId, quantity: 2 }])).status).toBe(
        200
      );
      let before = await snapshot();
      expect((await ret(app, orderId, 'receive')).status).toBe(200);
      expect((await step(app, orderId, 'deliver')).status).toBe(200);
      expect(await snapshot()).toEqual(before);

      expect((await ret(app, orderId, 'close')).status).toBe(200);
      before = await snapshot();
      expect((await ret(app, orderId, 'close')).status).toBe(200);
      const late = await restock(app, orderId, [{ orderItemId: lineId, quantity: 2 }]);
      expect(late.status).toBe(200);
      expect((await late.json()).order.returnStatus).toBe('closed');
      expect(await snapshot()).toEqual(before);
    });

    it('closes without restock when the goods are written off, and refuses a new restock afterwards', async () => {
      const app = composeApp({ orders: true });
      const { orderId, lineId } = await receivedReturn(app, 2);
      expect((await ret(app, orderId, 'close')).status).toBe(200);
      expect(await level()).toEqual({ onHand: 8, reserved: 0 });
      expect(await movementKinds()).toEqual(['deduct', 'reserve']);
      const before = await snapshot();
      const refused = await restock(app, orderId, [{ orderItemId: lineId, quantity: 1 }]);
      expect(refused.status).toBe(422);
      expect((await refused.json()).error.fields).toHaveProperty('returnStatus');
      expect(await snapshot()).toEqual(before);
    });

    it('refuses a restock before the return is received, and on an order with no return, writing nothing', async () => {
      const app = composeApp({ orders: true });
      const none = await orderAt(app, [...DELIVERED], 1);
      const requested = await orderAt(app, [...DELIVERED], 1);
      await walk(app, requested.orderId, ['request']);
      const approved = await orderAt(app, [...DELIVERED], 1);
      await walk(app, approved.orderId, ['request', 'approve']);
      const rejected = await orderAt(app, [...DELIVERED], 1);
      await walk(app, rejected.orderId, ['request', 'reject']);
      const shipped = await orderAt(app, ['process', 'pack', 'ship'], 1);
      const before = await snapshot();
      for (const { orderId } of [none, requested, approved, rejected, shipped]) {
        const response = await restock(app, orderId, [
          { orderItemId: await lineOf(orderId), quantity: 1 },
        ]);
        expect(response.status).toBe(422);
      }
      expect(await snapshot()).toEqual(before);
    });

    it('refuses another workspace with 404 and a removed member with 403, and never accepts a foreign line', async () => {
      const app = composeApp({ orders: true });
      const mine = await receivedReturn(app, 2);
      const other = await receivedReturn(app, 1);
      const before = await snapshot();
      expect(
        (await restock(app, mine.orderId, [{ orderItemId: mine.lineId, quantity: 1 }], outsider))
          .status
      ).toBe(404);
      // A line of another order is not a line of this one.
      expect(
        (await restock(app, mine.orderId, [{ orderItemId: other.lineId, quantity: 1 }])).status
      ).toBe(422);
      await db
        .update(workspaceMembers)
        .set({ removedAt: new Date() })
        .where(eq(workspaceMembers.id, agent.memberId));
      expect(
        (await restock(app, mine.orderId, [{ orderItemId: mine.lineId, quantity: 1 }])).status
      ).toBe(403);
      expect(await snapshot()).toEqual(before);
      expect(
        (await restock(app, mine.orderId, [{ orderItemId: mine.lineId, quantity: 1 }], admin))
          .status
      ).toBe(200);
    });

    it('answers 503 for restock while the gate is off whatever the body, and 401 and 404 before the gate', async () => {
      const closed = composeApp({ orders: false });
      const open = composeApp({ orders: true });
      const { orderId, lineId } = await receivedReturn(open, 2);
      const before = await snapshot();
      const path = `/orders/${orderId}/return/restock`;
      const bodies = [
        undefined,
        'not-json',
        { lines: [] },
        { lines: [{ orderItemId: lineId, quantity: 1 }] },
      ];
      for (const body of bodies) {
        const response = await closed.request(`/api/workspaces/${admin.workspaceId}${path}`, {
          method: 'POST',
          headers: {
            'x-test-user': agent.userId,
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          },
          body:
            body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
        });
        expect(response.status).toBe(503);
      }
      const signedOut = await closed.request(`/api/workspaces/${admin.workspaceId}${path}`, {
        method: 'POST',
      });
      expect(signedOut.status).toBe(401);
      expect(
        (await restock(closed, randomUUID(), [{ orderItemId: lineId, quantity: 1 }], outsider))
          .status
      ).toBe(404);
      expect(await snapshot()).toEqual(before);
    });

    it('validates the body: missing, malformed, empty, repeated lines and extra fields change nothing', async () => {
      const app = composeApp({ orders: true });
      const { orderId, lineId } = await receivedReturn(app, 2);
      const before = await snapshot();
      const line = { orderItemId: lineId, quantity: 1 };
      expect(
        (await send(app, `/orders/${orderId}/return/restock`, { method: 'POST' })).status
      ).toBe(400);
      for (const body of [
        {},
        { lines: [] },
        { lines: [line, line] },
        { lines: [{ ...line, quantity: 0 }] },
        { lines: [{ ...line, quantity: 1.5 }] },
        { lines: [{ ...line, inspected: false }] },
        { lines: [line], returnStatus: 'closed' },
      ]) {
        const response = await send(app, `/orders/${orderId}/return/restock`, {
          method: 'POST',
          body,
        });
        expect(response.status).toBe(422);
      }
      expect(await snapshot()).toEqual(before);
    });

    it('applies one restock when many identical requests race, and one winner when quantities differ', async () => {
      const app = composeApp({ orders: true });
      const identical = await receivedReturn(app, 4);
      const results = await Promise.all(
        Array.from({ length: 6 }, () =>
          restock(app, identical.orderId, [{ orderItemId: identical.lineId, quantity: 2 }])
        )
      );
      expect(results.map((response) => response.status)).toEqual(Array(6).fill(200));
      expect((await movementKinds()).filter((kind) => kind === 'restock')).toHaveLength(1);
      expect(await level()).toEqual({ onHand: 8, reserved: 0 });

      const contested = await receivedReturn(app, 2);
      const [first, second] = await Promise.all([
        restock(app, contested.orderId, [{ orderItemId: contested.lineId, quantity: 1 }]),
        restock(app, contested.orderId, [{ orderItemId: contested.lineId, quantity: 2 }]),
      ]);
      expect([first.status, second.status].sort()).toEqual([200, 409]);
      const winner = first.status === 200 ? 1 : 2;
      const restocks = await db
        .select()
        .from(stockMovements)
        .where(eq(stockMovements.kind, 'restock'));
      expect(restocks.filter((row) => row.orderItemId === contested.lineId)).toEqual([
        expect.objectContaining({ quantity: winner }),
      ]);
      expect(await level()).toEqual({ onHand: 6 + winner, reserved: 0 });
    });

    it('settles a racing restock and close consistently: restock first lands, close first refuses it', async () => {
      const app = composeApp({ orders: true });
      for (let round = 0; round < 6; round += 1) {
        const { orderId, lineId } = await receivedReturn(app, 1);
        const onHandBefore = (await level()).onHand;
        const [restocked, closed] = await Promise.all([
          restock(app, orderId, [{ orderItemId: lineId, quantity: 1 }]),
          ret(app, orderId, 'close'),
        ]);
        expect(closed.status).toBe(200);
        expect([200, 422]).toContain(restocked.status);
        expect((await level()).onHand).toBe(onHandBefore + (restocked.status === 200 ? 1 : 0));
        expect((await states(orderId)).returnStatus).toBe('closed');
      }
    });

    it('fails closed on a ledger with a stray row beside a restock instead of replaying over it', async () => {
      const app = composeApp({ orders: true });
      const { orderId, lineId } = await receivedReturn(app, 2);
      expect((await restock(app, orderId, [{ orderItemId: lineId, quantity: 2 }])).status).toBe(
        200
      );
      // The ledger is append-only, so corruption can only be an extra row; a release beside a deduct is one.
      await db.insert(stockMovements).values({
        workspaceId: admin.workspaceId,
        variantId,
        orderItemId: lineId,
        kind: 'release',
        quantity: 2,
      });
      const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      const before = await snapshot();
      expect((await ret(app, orderId, 'receive')).status).toBe(500);
      expect((await restock(app, orderId, [{ orderItemId: lineId, quantity: 2 }])).status).toBe(
        500
      );
      expect((await ret(app, orderId, 'close')).status).toBe(500);
      quiet.mockRestore();
      expect(await snapshot()).toEqual(before);
    });
  });
});
