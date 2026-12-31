import { randomUUID } from 'node:crypto';

import { WorkspaceRole } from '@repo/contracts';
import {
  customers,
  orderPaymentEntries,
  orders,
  productVariants,
  products,
  stockMovements,
  workspaceMembers,
  type Database,
} from '@repo/database';
import { eq } from 'drizzle-orm';

import { createApp } from '../../src/app';
import { createOutbound } from '../../src/modules/inbox/outbound';
import { createInboxRoutes } from '../../src/modules/inbox/routes';
import { createOtpGuards } from '../../src/modules/auth/otp/guards';
import { createAuthRouter } from '../../src/modules/auth/router';
import { cancelOrder } from '../../src/modules/orders/cancelOrder';
import { confirmOrder } from '../../src/modules/orders/confirmOrder';
import { createManualOrder } from '../../src/modules/orders/createOrder';
import { getOrder, listOrders } from '../../src/modules/orders/readOrders';
import { createOrderRoutes } from '../../src/modules/orders/routes';
import { adjustStock } from '../../src/modules/productManagement/adjustStock';
import { createProduct } from '../../src/modules/productManagement/createProduct';
import { catalogWritePolicy } from '../../src/modules/productManagement/policy';
import { createProductRoutes } from '../../src/modules/products/routes';
import { createWorkspaceRoutes } from '../../src/modules/workspaces/routes';
import {
  addCatalogMember,
  catalogTenant,
  productBody,
  type CatalogActor,
} from '../utils/productFixtures';
import { createMemoryRateLimiter } from '../utils/memoryRateLimiter';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';
import { UNUSED_FULFILMENT_STEPS } from '../utils/fulfilmentRouteStubs';

const ADDRESS = {
  recipientName: 'TEST-ONLY Recipient',
  phone: '+12025550100',
  line1: 'TEST-ONLY Address Line',
  city: 'TEST-ONLY City',
  state: 'TEST-ONLY State',
  postalCode: '999999',
  country: 'IN',
};

describe('composed app: catalog, create, confirm and cancel over HTTP (real Postgres)', () => {
  let test: TestDatabase;
  let db: Database;
  let admin: CatalogActor;
  let agent: CatalogActor;
  let outsider: CatalogActor;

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
  });

  /** Builds the whole app the way index.ts does, with real services, a stub sign-in and the two independent default-off write gates as given. */
  function composeApp(gates: { orders: boolean; catalog?: boolean }) {
    const members = new Map([
      [
        admin.userId,
        { workspaceId: admin.workspaceId, memberId: admin.memberId, role: WorkspaceRole.ADMIN },
      ],
      [
        agent.userId,
        { workspaceId: agent.workspaceId, memberId: agent.memberId, role: WorkspaceRole.AGENT },
      ],
      [
        outsider.userId,
        {
          workspaceId: outsider.workspaceId,
          memberId: outsider.memberId,
          role: WorkspaceRole.ADMIN,
        },
      ],
    ]);
    const getSessionUser = async (headers: Headers) => {
      const userId = headers.get('x-test-user');
      return userId ? { id: userId, name: 'Seller', role: 'user' } : null;
    };
    const findMembership = async (workspaceId: string, userId: string) => {
      const member = members.get(userId);
      return member?.workspaceId === workspaceId
        ? { memberId: member.memberId, role: member.role }
        : null;
    };
    return createApp({
      corsOrigins: [],
      authHandler: createAuthRouter({
        auth: {
          handler: async () => new Response(null, { status: 404 }),
          api: { getSession: async () => null },
        },
        db,
        socialProviders: [],
        mailEnabled: false,
        otpGuards: createOtpGuards(createMemoryRateLimiter()),
        findEmailAccount: async () => null,
      }),
      inboxRoutes: createInboxRoutes({
        db,
        outbound: createOutbound(false),
        getSessionUser,
        findMembership,
      }),
      productRoutes: createProductRoutes({
        db,
        getSessionUser,
        findMembership,
        createProduct: (request) => createProduct(db, request, catalogWritePolicy),
        adjustStock: (request) => adjustStock(db, request, catalogWritePolicy),
        createEnabled: gates.catalog ?? false,
        stockAdjustEnabled: gates.catalog ?? false,
      }),
      workspaceRoutes: createWorkspaceRoutes({
        getSessionUser: async () => null,
        findMembership: async () => null,
        listWorkspaces: async () => [],
        createWorkspace: async () => ({
          status: 'limit_reached',
          limitKey: 'workspaces.max',
          limit: 0,
          current: 0,
        }),
        listMembers: async () => [],
      }),
      orderRoutes: createOrderRoutes({
        ...UNUSED_FULFILMENT_STEPS,
        getSessionUser,
        findMembership,
        createOrder: (request) => createManualOrder(db, request),
        createEnabled: gates.orders,
        manualCreateEnabled: gates.orders,
        listOrders: (request) => listOrders(db, request),
        readOrder: (request) => getOrder(db, request),
        confirmOrder: (request) => confirmOrder(db, request),
        cancelOrder: (request) => cancelOrder(db, request),
      }),
    });
  }

  /** Creates a product through the catalog service, stocks its first variant and adds a customer. */
  async function seedCatalog() {
    const { product } = await createProduct(
      db,
      {
        actor: admin,
        idempotencyKey: 'lifecycle-seed-' + crypto.randomUUID(),
        input: productBody(),
      },
      catalogWritePolicy
    );
    const variantId = product.variants[0]!.id;
    await db.update(productVariants).set({ onHand: 10 }).where(eq(productVariants.id, variantId));
    const [customer] = await db
      .insert(customers)
      .values({ workspaceId: admin.workspaceId, displayName: 'TEST-ONLY Customer' })
      .returning();
    return { variantId, productId: product.id, customerId: customer!.id };
  }

  /** Sends a request as the workspace's agent. */
  function send(
    app: ReturnType<typeof composeApp>,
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

  /** The reserved count and on-hand quantity the catalog read endpoint reports for a variant. */
  async function catalogLevel(app: ReturnType<typeof composeApp>, productId: string) {
    const response = await send(app, `/products/variants?productId=${productId}`);
    expect(response.status).toBe(200);
    const { items } = await response.json();
    return items.map(
      (item: { id: string; onHand: number; reserved: number; available: number }) => ({
        id: item.id,
        onHand: item.onHand,
        reserved: item.reserved,
        available: item.available,
      })
    );
  }

  it('runs create, confirm, cancel and replay end to end with exact reserved quantity, and no payment or shipment change', async () => {
    const { variantId, productId, customerId } = await seedCatalog();
    const app = composeApp({ orders: true });

    const created = await send(app, '/orders', {
      method: 'POST',
      key: 'composed-' + randomUUID(),
      body: {
        customerId,
        lines: [{ variantId, quantity: 3, discountMinor: 0 }],
        shippingMinor: 0,
        shippingAddress: ADDRESS,
      },
    });
    expect(created.status).toBe(201);
    const orderId = (await created.json()).order.id as string;
    expect(
      (await catalogLevel(app, productId)).find((row: { id: string }) => row.id === variantId)
    ).toMatchObject({ onHand: 10, reserved: 0, available: 10 });

    const confirmed = await send(app, `/orders/${orderId}/confirm`, { method: 'POST' });
    expect(confirmed.status).toBe(200);
    expect(
      (await catalogLevel(app, productId)).find((row: { id: string }) => row.id === variantId)
    ).toMatchObject({ onHand: 10, reserved: 3, available: 7 });

    const detailBefore = (await (await send(app, `/orders/${orderId}`)).json()).order;
    const cancelled = await send(app, `/orders/${orderId}/cancel`, { method: 'POST' });
    expect(cancelled.status).toBe(200);
    const cancelledBody = await cancelled.json();
    expect(cancelledBody.order).toMatchObject({
      id: orderId,
      status: 'cancelled',
      paymentStatus: detailBefore.paymentStatus,
      fulfilmentStatus: detailBefore.fulfilmentStatus,
      returnStatus: detailBefore.returnStatus,
    });
    expect(
      (await catalogLevel(app, productId)).find((row: { id: string }) => row.id === variantId)
    ).toMatchObject({ onHand: 10, reserved: 0, available: 10 });

    const replay = await send(app, `/orders/${orderId}/cancel`, { method: 'POST' });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(cancelledBody);

    const ledger = await db.select().from(stockMovements);
    expect(ledger.map((row) => [row.kind, row.quantity]).sort()).toEqual([
      ['release', 3],
      ['reserve', 3],
    ]);
    expect(await db.select().from(orderPaymentEntries)).toHaveLength(0);
    const listed = await (await send(app, '/orders')).json();
    expect(listed.items).toEqual([expect.objectContaining({ id: orderId, status: 'cancelled' })]);
  });

  it('answers 503 for create, confirm and cancel while the gate is off, and still serves reads', async () => {
    const { variantId, customerId } = await seedCatalog();
    const open = composeApp({ orders: true });
    const created = await send(open, '/orders', {
      method: 'POST',
      key: 'composed-' + randomUUID(),
      body: {
        customerId,
        lines: [{ variantId, quantity: 2, discountMinor: 0 }],
        shippingMinor: 0,
        shippingAddress: ADDRESS,
      },
    });
    const orderId = (await created.json()).order.id as string;
    await send(open, `/orders/${orderId}/confirm`, { method: 'POST' });

    const closed = composeApp({ orders: false });
    for (const suffix of ['/confirm', '/cancel']) {
      expect((await send(closed, `/orders/${orderId}${suffix}`, { method: 'POST' })).status).toBe(
        503
      );
    }
    expect((await send(closed, '/orders', { method: 'POST', body: {} })).status).toBe(503);
    expect((await send(closed, `/orders/${orderId}`)).status).toBe(200);
    const [row] = await db.select().from(orders).where(eq(orders.id, orderId));
    expect(row!.status).toBe('confirmed');
    expect(await db.select().from(stockMovements)).toHaveLength(1);
  });

  it('refuses a cross-tenant caller with 404, and a removed member with 403, leaving the reservation intact', async () => {
    const { variantId, customerId } = await seedCatalog();
    const app = composeApp({ orders: true });
    const created = await send(app, '/orders', {
      method: 'POST',
      key: 'composed-' + randomUUID(),
      body: {
        customerId,
        lines: [{ variantId, quantity: 2, discountMinor: 0 }],
        shippingMinor: 0,
        shippingAddress: ADDRESS,
      },
    });
    const orderId = (await created.json()).order.id as string;
    await send(app, `/orders/${orderId}/confirm`, { method: 'POST' });

    const crossTenant = await send(app, `/orders/${orderId}/cancel`, {
      method: 'POST',
      user: outsider,
    });
    expect(crossTenant.status).toBe(404);

    await db
      .update(workspaceMembers)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMembers.id, agent.memberId));
    const removed = await send(app, `/orders/${orderId}/cancel`, { method: 'POST' });
    expect(removed.status).toBe(403);
    const [row] = await db.select().from(orders).where(eq(orders.id, orderId));
    expect(row!.status).toBe('confirmed');
    const ledger = await db.select().from(stockMovements);
    expect(ledger.map((entry) => entry.kind)).toEqual(['reserve']);
  });

  it('keeps the catalog-write gate and the order-write gate independent, both off by default', async () => {
    const missingOrder = randomUUID();
    const createInput = {
      method: 'POST',
      body: productBody(),
      user: admin,
      key: 'gate-independence-' + randomUUID(),
    } as const;

    const catalogOnly = composeApp({ orders: false, catalog: true });
    expect((await send(catalogOnly, '/products', createInput)).status).toBe(201);
    expect((await db.select().from(products)).length).toBe(1);
    expect(
      (await send(catalogOnly, `/orders/${missingOrder}/cancel`, { method: 'POST' })).status
    ).toBe(503);

    const ordersOnly = composeApp({ orders: true });
    expect((await send(ordersOnly, '/products', createInput)).status).toBe(503);
    expect((await db.select().from(products)).length).toBe(1);
    expect(
      (await send(ordersOnly, `/orders/${missingOrder}/cancel`, { method: 'POST' })).status
    ).toBe(404);

    const bothOff = composeApp({ orders: false });
    expect((await send(bothOff, '/products', createInput)).status).toBe(503);
    expect((await send(bothOff, `/orders/${missingOrder}/cancel`, { method: 'POST' })).status).toBe(
      503
    );
  });
});
