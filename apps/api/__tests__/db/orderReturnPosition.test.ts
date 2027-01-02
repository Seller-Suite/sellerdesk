import { randomUUID } from 'node:crypto';

import {
  WorkspaceRole,
  returnPositionResponseSchema,
  actorBoundReturnPositionResponseSchema,
} from '@repo/contracts';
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
import { createOrderReturnRoutes } from '../../src/modules/orderReturns';
import { OrderRequestError } from '../../src/modules/orders/errors';
import { readReturnPosition } from '../../src/modules/orderReturns/readReturnPosition';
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
const DELIVERED = ['process', 'pack', 'ship', 'deliver'] as const;
const RTO = ['process', 'pack', 'ship', 'return-to-origin'] as const;
const POSITION_KEYS = [
  'fulfilmentStatus',
  'ledger',
  'lines',
  'orderId',
  'orderVersion',
  'restockOpen',
  'returnStatus',
  'status',
];

describe('return and restock position over HTTP (real Postgres)', () => {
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
      { actor: admin, idempotencyKey: `position-seed-${randomUUID()}`, input: productBody() },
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

  /** Composes the order routes and the return position route over the real services. */
  function composeApp() {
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
        createEnabled: true,
        manualCreateEnabled: true,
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
      orderReturnRoutes: createOrderReturnRoutes({
        getSessionUser,
        findMembership,
        readReturnPosition: (request) => readReturnPosition(db, request),
      }),
    });
  }
  type App = ReturnType<typeof composeApp>;

  /** Sends a request as the agent of the admin's workspace unless another user or workspace is given. */
  function send(
    app: App,
    path: string,
    init: {
      method?: string;
      body?: unknown;
      key?: string;
      user?: CatalogActor | null;
      workspaceId?: string;
    } = {}
  ) {
    const headers: Record<string, string> = {};
    if (init.user !== null) headers['x-test-user'] = (init.user ?? agent).userId;
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    if (init.key) headers['idempotency-key'] = init.key;
    return app.request(`/api/workspaces/${init.workspaceId ?? admin.workspaceId}${path}`, {
      method: init.method ?? 'GET',
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  }

  /** Creates and confirms one order of the given quantity, then walks the given fulfilment steps. */
  async function orderAt(app: App, steps: readonly string[], quantity = 3) {
    const created = await send(app, '/orders', {
      method: 'POST',
      key: `position-${randomUUID()}`,
      body: {
        customerId,
        lines: [{ variantId, quantity, discountMinor: 0 }],
        shippingMinor: 0,
        shippingAddress: ADDRESS,
      },
    });
    expect(created.status).toBe(201);
    const orderId = (await created.json()).order.id as string;
    expect((await send(app, `/orders/${orderId}/confirm`, { method: 'POST' })).status).toBe(200);
    for (const name of steps) {
      const versioned = name === 'pack';
      const [row] = await db
        .select({ v: orders.version })
        .from(orders)
        .where(eq(orders.id, orderId));
      const response = await send(app, `/orders/${orderId}/${name}`, {
        method: 'POST',
        body: versioned ? { expectedVersion: row!.v } : undefined,
      });
      expect(response.status).toBe(200);
    }
    const [item] = await db.select().from(orderItems).where(eq(orderItems.orderId, orderId));
    return { orderId, lineId: item!.id };
  }

  /** Posts one return step as the agent. */
  function returnStep(app: App, orderId: string, name: string) {
    return send(app, `/orders/${orderId}/return/${name}`, { method: 'POST' });
  }

  /** Posts a restock of one line. */
  function restock(app: App, orderId: string, lineId: string, quantity: number) {
    return send(app, `/orders/${orderId}/return/restock`, {
      method: 'POST',
      body: { lines: [{ orderItemId: lineId, quantity }] },
    });
  }

  /** Reads the position over HTTP and validates it against the contract. */
  async function position(app: App, orderId: string, init: Parameters<typeof send>[2] = {}) {
    const response = await send(app, `/orders/${orderId}/return-position`, init);
    expect(response.status).toBe(200);
    return returnPositionResponseSchema.parse(await response.json());
  }

  /** The variant's on-hand count straight from the table. */
  async function onHand(): Promise<number> {
    const [row] = await db
      .select({ onHand: productVariants.onHand })
      .from(productVariants)
      .where(eq(productVariants.id, variantId));
    return row!.onHand;
  }

  /** Everything a read must not change: orders, stock levels, movements and payments. */
  async function snapshot() {
    return {
      orders: await db.select().from(orders).orderBy(asc(orders.orderSequence)),
      variants: await db.select().from(productVariants).orderBy(asc(productVariants.id)),
      movements: await db.select().from(stockMovements).orderBy(asc(stockMovements.id)),
      payments: await db.select().from(orderPaymentEntries),
    };
  }

  it('reads exact actor-bound return position over actual HTTP/PG without any writes', async () => {
    const app = composeApp();
    const { orderId, lineId } = await orderAt(app, DELIVERED);
    for (const name of ['request', 'approve', 'receive'])
      expect((await returnStep(app, orderId, name)).status).toBe(200);
    const before = await snapshot();
    const path = `/orders/${orderId}/return-position/actor-bound`;
    const body = { expectedMemberId: agent.memberId, expectedUserId: agent.userId };
    const actual = await send(app, path, { method: 'POST', body });
    expect(actual.status).toBe(200);
    expect(actual.headers.get('cache-control')).toBe('private, no-store');
    const result = actorBoundReturnPositionResponseSchema.parse(await actual.json());
    expect(result).toMatchObject({
      workspaceId: admin.workspaceId,
      memberId: agent.memberId,
      userId: agent.userId,
      position: {
        orderId,
        returnStatus: 'received',
        lines: [
          { orderItemId: lineId, orderedQuantity: 3, deductedQuantity: 3, restockedQuantity: null },
        ],
      },
    });
    expect(
      (
        await send(app, path, {
          method: 'POST',
          body: { ...body, expectedMemberId: admin.memberId },
        })
      ).status
    ).toBe(404);
    expect(
      (await send(app, path, { method: 'POST', body: { ...body, expectedUserId: admin.userId } }))
        .status
    ).toBe(404);
    expect(
      (
        await send(app, path, {
          method: 'POST',
          body: { expectedMemberId: outsider.memberId, expectedUserId: outsider.userId },
          user: outsider,
          workspaceId: outsider.workspaceId,
        })
      ).status
    ).toBe(404);
    expect(await snapshot()).toEqual(before);
    // A stale route role cannot authorize a snapshot read under a newly changed DB role.
    await db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.ADMIN })
      .where(eq(workspaceMembers.id, agent.memberId));
    expect((await send(app, path, { method: 'POST', body })).status).toBe(403);
  });

  it('reads the position through the delivered return lifecycle, writing nothing and restocking once', async () => {
    const app = composeApp();
    const { orderId, lineId } = await orderAt(app, []);

    const before = await snapshot();
    const reserved = await send(app, `/orders/${orderId}/return-position`);
    expect(reserved.headers.get('cache-control')).toBe('private, no-store');
    const reservedBody = returnPositionResponseSchema.parse(await reserved.json());
    expect(Object.keys(reservedBody).sort()).toEqual(POSITION_KEYS);
    expect(reservedBody).toMatchObject({
      ledger: 'not_deducted',
      restockOpen: false,
      returnStatus: 'none',
      lines: [
        { orderItemId: lineId, orderedQuantity: 3, deductedQuantity: 0, restockedQuantity: null },
      ],
    });
    expect(await snapshot()).toEqual(before);

    for (const name of DELIVERED.slice(0, 2)) {
      const [row] = await db
        .select({ v: orders.version })
        .from(orders)
        .where(eq(orders.id, orderId));
      expect(
        (
          await send(app, `/orders/${orderId}/${name}`, {
            method: 'POST',
            body: name === 'pack' ? { expectedVersion: row!.v } : undefined,
          })
        ).status
      ).toBe(200);
    }
    for (const name of DELIVERED.slice(2)) {
      expect((await send(app, `/orders/${orderId}/${name}`, { method: 'POST' })).status).toBe(200);
    }
    expect(await position(app, orderId)).toMatchObject({
      status: 'delivered',
      fulfilmentStatus: 'delivered',
      ledger: 'deducted',
      restockOpen: false,
      lines: [{ deductedQuantity: 3, restockedQuantity: null }],
    });

    for (const name of ['request', 'approve']) {
      expect((await returnStep(app, orderId, name)).status).toBe(200);
      expect((await position(app, orderId)).restockOpen).toBe(false);
    }
    expect((await returnStep(app, orderId, 'receive')).status).toBe(200);
    const received = await position(app, orderId);
    expect(received).toMatchObject({ returnStatus: 'received', restockOpen: true });
    expect(await onHand()).toBe(7);

    expect((await restock(app, orderId, lineId, 1)).status).toBe(200);
    const partial = await position(app, orderId);
    expect(partial).toMatchObject({
      restockOpen: false,
      lines: [{ deductedQuantity: 3, restockedQuantity: 1 }],
    });
    expect(partial.orderVersion).toBe(received.orderVersion);
    expect(await onHand()).toBe(8);

    // An identical retry replays; a different quantity is refused; neither restocks a second time.
    expect((await restock(app, orderId, lineId, 1)).status).toBe(200);
    expect((await restock(app, orderId, lineId, 3)).status).toBe(409);
    expect(await position(app, orderId)).toEqual(partial);
    expect(await onHand()).toBe(8);

    expect((await returnStep(app, orderId, 'close')).status).toBe(200);
    expect(await position(app, orderId)).toMatchObject({
      returnStatus: 'closed',
      restockOpen: false,
      lines: [{ deductedQuantity: 3, restockedQuantity: 1 }],
    });
    expect(await db.select().from(orderPaymentEntries)).toEqual([]);
  });

  it('shows a returned-to-origin parcel as deducted and lets a close end the return with no restock', async () => {
    const app = composeApp();
    const { orderId, lineId } = await orderAt(app, RTO);
    for (const name of ['request', 'approve', 'receive']) {
      expect((await returnStep(app, orderId, name)).status).toBe(200);
    }
    expect(await position(app, orderId)).toMatchObject({
      status: 'shipped',
      fulfilmentStatus: 'rto',
      returnStatus: 'received',
      ledger: 'deducted',
      restockOpen: true,
      lines: [{ deductedQuantity: 3, restockedQuantity: null }],
    });

    expect((await returnStep(app, orderId, 'close')).status).toBe(200);
    const closed = await position(app, orderId);
    expect(closed).toMatchObject({
      returnStatus: 'closed',
      restockOpen: false,
      lines: [{ restockedQuantity: null }],
    });
    const late = await restock(app, orderId, lineId, 3);
    expect(late.status).toBe(422);
    expect(await position(app, orderId)).toEqual(closed);
    expect(await onHand()).toBe(7);
  });

  it('reads a cancelled order as not deducted, not as a fault, and a tampered record as inconsistent', async () => {
    const app = composeApp();
    const cancelled = await orderAt(app, []);
    expect(
      (await send(app, `/orders/${cancelled.orderId}/cancel`, { method: 'POST' })).status
    ).toBe(200);
    expect(await position(app, cancelled.orderId)).toMatchObject({
      status: 'cancelled',
      ledger: 'not_deducted',
      restockOpen: false,
      lines: [{ deductedQuantity: 0, restockedQuantity: null }],
    });

    // A restock row with no deduction behind it cannot be real stock history.
    const tampered = await orderAt(app, []);
    await db.insert(stockMovements).values({
      workspaceId: admin.workspaceId,
      variantId,
      orderItemId: tampered.lineId,
      kind: 'restock',
      quantity: 1,
      inspected: true,
      createdByMemberId: agent.memberId,
    });
    expect(await position(app, tampered.orderId)).toMatchObject({
      ledger: 'inconsistent',
      restockOpen: false,
      lines: [{ deductedQuantity: 0, restockedQuantity: null }],
    });
  });

  it('keeps tenants apart: foreign, malformed, unauthenticated, removed and permissionless readers are refused', async () => {
    const app = composeApp();
    const { orderId } = await orderAt(app, DELIVERED);

    // The outsider's own workspace never finds this workspace's order; the foreign workspace answers a
    // non-member 404 as well, so the order's existence is never confirmed.
    const ownWorkspace = await send(app, `/orders/${orderId}/return-position`, {
      user: outsider,
      workspaceId: outsider.workspaceId,
    });
    expect(ownWorkspace.status).toBe(404);
    expect(JSON.stringify(await ownWorkspace.json())).not.toContain('deducted');
    const foreignWorkspace = await send(app, `/orders/${orderId}/return-position`, {
      user: outsider,
    });
    expect(foreignWorkspace.status).toBe(404);
    expect(JSON.stringify(await foreignWorkspace.json())).not.toContain('deducted');
    expect((await send(app, `/orders/${orderId}/return-position`, { user: null })).status).toBe(
      401
    );
    for (const refused of [
      await send(app, `/orders/${orderId}/return-position`, { user: null }),
      await send(app, '/orders/not-a-uuid/return-position'),
      ownWorkspace,
      foreignWorkspace,
    ]) {
      expect(refused.headers.get('cache-control')).toBe('private, no-store');
    }
    expect((await send(app, '/orders/not-a-uuid/return-position')).status).toBe(404);
    expect((await send(app, `/orders/${randomUUID()}/return-position`)).status).toBe(404);

    const request = {
      userId: agent.userId,
      workspaceId: admin.workspaceId,
      memberId: agent.memberId,
      permissions: ['orders.read'] as const,
      orderId,
    };
    // A member of another workspace is refused before any order is looked up, and a real member of the
    // other workspace never finds this workspace's order.
    await expect(
      readReturnPosition(db, { ...request, workspaceId: outsider.workspaceId })
    ).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(
      readReturnPosition(db, {
        ...request,
        workspaceId: outsider.workspaceId,
        memberId: outsider.memberId,
        userId: outsider.userId,
      })
    ).rejects.toMatchObject({ kind: 'not_found' });
    await expect(readReturnPosition(db, { ...request, permissions: [] })).rejects.toBeInstanceOf(
      OrderRequestError
    );
    await db
      .update(workspaceMembers)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMembers.id, agent.memberId));
    await expect(readReturnPosition(db, request)).rejects.toMatchObject({ kind: 'forbidden' });
  });

  it('never shows a torn position while identical restocks and reads race, and settles a restock-versus-close race', async () => {
    const app = composeApp();
    const raced = await orderAt(app, DELIVERED);
    for (const name of ['request', 'approve', 'receive']) {
      expect((await returnStep(app, raced.orderId, name)).status).toBe(200);
    }

    const results = await Promise.all([
      ...Array.from({ length: 5 }, () => restock(app, raced.orderId, raced.lineId, 3)),
      ...Array.from({ length: 5 }, () => position(app, raced.orderId)),
    ]);
    const restocks = results.slice(0, 5) as Response[];
    const reads = results.slice(5) as Awaited<ReturnType<typeof position>>[];
    expect(restocks.map((response) => response.status)).toEqual([200, 200, 200, 200, 200]);
    for (const read of reads) {
      // Either entirely before the restock or entirely after it; never open with a restock recorded.
      expect(
        read.restockOpen
          ? read.lines[0]!.restockedQuantity === null
          : read.lines[0]!.restockedQuantity === 3
      ).toBe(true);
    }
    expect(await position(app, raced.orderId)).toMatchObject({
      restockOpen: false,
      lines: [{ deductedQuantity: 3, restockedQuantity: 3 }],
    });
    expect(await onHand()).toBe(10);
    expect(
      (await db.select().from(stockMovements)).filter((movement) => movement.kind === 'restock')
    ).toHaveLength(1);

    const second = await orderAt(app, DELIVERED);
    for (const name of ['request', 'approve', 'receive']) {
      expect((await returnStep(app, second.orderId, name)).status).toBe(200);
    }
    const [restocked, closed] = await Promise.all([
      restock(app, second.orderId, second.lineId, 3),
      returnStep(app, second.orderId, 'close'),
    ]);
    expect(closed.status).toBe(200);
    expect([200, 422]).toContain(restocked.status);
    const settled = await position(app, second.orderId);
    expect(settled).toMatchObject({ returnStatus: 'closed', restockOpen: false });
    // The position agrees with the shelf: restocked exactly when the units went back, never twice.
    const shelf = await onHand();
    expect(settled.lines[0]!.restockedQuantity).toBe(restocked.status === 200 ? 3 : null);
    expect(shelf).toBe(restocked.status === 200 ? 10 : 7);
  });
  it('binds the read to the session user: a substituted, rebound or malformed actor is refused', async () => {
    const app = composeApp();
    const { orderId } = await orderAt(app, DELIVERED);
    const request = {
      userId: agent.userId,
      workspaceId: admin.workspaceId,
      memberId: agent.memberId,
      permissions: ['orders.read'] as const,
      orderId,
    };
    await expect(readReturnPosition(db, request)).resolves.toMatchObject({ orderId });

    // The admin's member id with the agent's session user: a real member of this workspace, but not theirs.
    await expect(
      readReturnPosition(db, { ...request, memberId: admin.memberId })
    ).rejects.toMatchObject({ kind: 'forbidden' });
    // The agent's own member with another real user's session.
    await expect(
      readReturnPosition(db, { ...request, userId: outsider.userId })
    ).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(
      readReturnPosition(db, { ...request, userId: 'not-a-uuid' })
    ).rejects.toMatchObject({ kind: 'forbidden' });

    // After the member row is rebound to another account, the original session is refused over HTTP too.
    await db
      .update(workspaceMembers)
      .set({ userId: outsider.userId })
      .where(eq(workspaceMembers.id, agent.memberId));
    await expect(readReturnPosition(db, request)).rejects.toMatchObject({ kind: 'forbidden' });
    const rebound = await send(app, `/orders/${orderId}/return-position`);
    expect(rebound.status).toBe(403);
    expect(rebound.headers.get('cache-control')).toBe('private, no-store');
    expect(JSON.stringify(await rebound.json())).not.toContain('deducted');
  });
});
