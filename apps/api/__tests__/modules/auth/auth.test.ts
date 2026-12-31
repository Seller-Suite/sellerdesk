import { createInboxRoutes } from '../../../src/modules/inbox/routes';
import { LEDGER_MESSAGES } from '../../../src/modules/orderPayments/constants';
import { createOrderPaymentRoutes } from '../../../src/modules/orderPayments/routes';
import { speakingFulfilmentContract } from '../../utils/orderContract';
import { createOrderRoutes } from '../../../src/modules/orders/routes';
import { createProductRoutes } from '../../../src/modules/products/routes';
import { createFakeDatabase } from '../../utils/fakeDatabase';
import { WorkspaceRole } from '@repo/contracts';
import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';

import { createApp } from '../../../src/app';
import { metaWebhook } from '../../../src/webhooks/metaWebhook';
import { PROVIDER, signed } from '../../utils/webhookFixtures';
import { createOtpGuards } from '../../../src/modules/auth/otp/guards';
import { createAuthRouter } from '../../../src/modules/auth/router';
import { createWorkspaceRoutes } from '../../../src/modules/workspaces/routes';
import { createMemoryRateLimiter } from '../../utils/memoryRateLimiter';
import { UNUSED_FULFILMENT_STEPS } from '../../utils/fulfilmentRouteStubs';

const origin = 'http://localhost:8081';
const productWorkspaceId = randomUUID();
const productWorkspaceOrderId = randomUUID();
// The session user the inbox reads revalidate: a real account id, since an actor that is not a UUID is refused.
const inboxActorUserId = randomUUID();

/** Rollout gates and member role for a composed app; every gate defaults to off. */
type SetupOptions = { catalogEnabled?: boolean; ordersEnabled?: boolean; role?: WorkspaceRole };

/** Mounts the real auth router with stubbed Better Auth and database access. */
function setupApp(memberId?: string, options: SetupOptions = {}) {
  const { catalogEnabled = false, ordersEnabled = false } = options;
  const role = options.role ?? WorkspaceRole.AGENT;
  // Refunds need the owner or admin permission, so the payment router defaults to an owner.
  const ledgerRole = options.role ?? WorkspaceRole.OWNER;
  // A read revalidates the actor in its own snapshot: first the active workspace, then the member's current role and join time
  // (both rows belong to the authorized agent that findMembership names below), and only then the counts.
  const { db } = createFakeDatabase([
    [{ status: 'active' }],
    [{ role: WorkspaceRole.AGENT, joinedAt: new Date(0) }],
    [{ all: 0, unread: 0, resolved: 0, needsAction: 0 }],
  ]);
  const inboxRoutes = createInboxRoutes({
    db,
    outbound: { providerSends: true, sendMessage: jest.fn(), retryMessage: jest.fn() },
    getSessionUser: async () =>
      memberId ? { id: inboxActorUserId, name: 'Seller', role: 'user' } : null,
    findMembership: async () => (memberId ? { memberId, role: WorkspaceRole.AGENT } : null),
  });
  // Each catalog GET first re-checks the actor (a member row), then reads its page.
  const productDb = createFakeDatabase([
    [{ role: WorkspaceRole.AGENT }],
    [],
    [{ role: WorkspaceRole.AGENT }],
    [],
  ]);
  const createProduct = jest.fn();
  const productRoutes = createProductRoutes({
    db: productDb.db,
    getSessionUser: async () =>
      memberId ? { id: inboxActorUserId, name: 'Seller', role: 'user' } : null,
    findMembership: async (workspaceId) =>
      memberId && workspaceId === productWorkspaceId ? { memberId, role } : null,
    createProduct,
    adjustStock: jest.fn(),
    createEnabled: catalogEnabled,
    stockAdjustEnabled: catalogEnabled,
  });
  const createOrder = jest.fn();
  const confirmOrder = jest.fn(async () => ({ order: { id: productWorkspaceOrderId } }) as never);
  const cancelOrder = jest.fn(
    async () => ({ order: { id: productWorkspaceOrderId }, replayed: false }) as never
  );
  const listOrders = jest.fn(async () => ({ items: [], nextCursor: null }));
  const readOrder = jest.fn(async ({ orderId }: { orderId: string }) =>
    orderId === productWorkspaceOrderId ? ({ id: orderId } as never) : null
  );
  const orderRoutes = createOrderRoutes({
    ...UNUSED_FULFILMENT_STEPS,
    getSessionUser: async () => (memberId ? { id: 'user', name: 'Seller', role: 'user' } : null),
    findMembership: async (workspaceId) =>
      memberId && workspaceId === productWorkspaceId ? { memberId, role } : null,
    createOrder,
    createEnabled: ordersEnabled,
    manualCreateEnabled: ordersEnabled,
    listOrders,
    readOrder,
    confirmOrder,
    cancelOrder,
  });
  const recordLedgerEntry = jest.fn();
  const orderPaymentRoutes = createOrderPaymentRoutes({
    getSessionUser: async () => (memberId ? { id: 'user', name: 'Seller', role: 'user' } : null),
    findMembership: async (workspaceId) =>
      memberId && workspaceId === productWorkspaceId ? { memberId, role: ledgerRole } : null,
    recordLedgerEntry,
    readPaymentHistory: jest.fn(),
    writesEnabled: ordersEnabled,
  });
  const authHandler = jest.fn(async (request: Request) =>
    Response.json({ path: new URL(request.url).pathname, method: request.method })
  );
  return {
    app: speakingFulfilmentContract(
      createApp({
        inboxRoutes,
        productRoutes,
        orderRoutes,
        orderPaymentRoutes,
        corsOrigins: [origin],
        webhookRoutes: metaWebhook({
          db,
          provider: PROVIDER,
        }),
        authHandler: createAuthRouter({
          auth: { handler: authHandler, api: { getSession: async () => null } },
          db,
          socialProviders: [],
          mailEnabled: false,
          otpGuards: createOtpGuards(createMemoryRateLimiter()),
          findEmailAccount: async () => null,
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
      })
    ),
    authHandler,
    productCalls: productDb.calls,
    createOrder,
    createProduct,
    listOrders,
    readOrder,
    confirmOrder,
    recordLedgerEntry,
    cancelOrder,
  };
}

it('mounts the signed webhook outside the auth dispatcher', async () => {
  const { app, authHandler } = setupApp();
  const path = '/webhooks/meta/whatsapp';
  const query = '?hub.mode=subscribe&hub.verify_token=fixture&hub.challenge=42';
  expect(await (await app.request(path + query)).text()).toBe('42');
  const post = signed('{"object":"whatsapp_business_account","entry":[]}');
  expect((await app.request(path, post)).status).toBe(200);
  expect((await app.request(path, { ...post, body: post.body + ' ' })).status).toBe(401);
  expect(authHandler).not.toHaveBeenCalled();
});

describe('auth routing', () => {
  it('permits the needs-action PUT preflight from a configured browser origin', async () => {
    const { app } = setupApp();
    const response = await app.request(
      '/api/workspaces/' + randomUUID() + '/inbox/conversations/' + randomUUID() + '/needs-action',
      {
        method: 'OPTIONS',
        headers: {
          Origin: origin,
          'Access-Control-Request-Method': 'PUT',
          'Access-Control-Request-Headers': 'content-type',
        },
      }
    );
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe(origin);
    expect(response.headers.get('access-control-allow-methods')?.split(/, */)).toContain('PUT');
  });
  it('mounts inbox counts behind session auth before the broader workspace router', async () => {
    const path = '/api/workspaces/' + randomUUID() + '/inbox/counts';
    expect((await setupApp().app.request(path)).status).toBe(401);
    const memberId = randomUUID();
    const { app, authHandler } = setupApp(memberId);
    const result = await app.request(path);
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({
      currentMemberId: memberId,
      all: 0,
      unread: 0,
      resolved: 0,
      needsAction: 0,
    });
    expect(authHandler).not.toHaveBeenCalled();
  });
  it('keeps refusing the inbox counts for an actor that is not the bound, active member', async () => {
    const memberId = randomUUID();
    const routes = (actorUserId: string, queue: unknown[]) => {
      const { db, calls } = createFakeDatabase(queue);
      const app = new Hono().route(
        '/',
        createInboxRoutes({
          db,
          outbound: { providerSends: true, sendMessage: jest.fn(), retryMessage: jest.fn() },
          getSessionUser: async () => ({ id: actorUserId, name: 'Seller', role: 'user' }),
          findMembership: async () => ({ memberId, role: WorkspaceRole.AGENT }),
        })
      );
      return { app, calls };
    };
    const path = '/api/workspaces/' + randomUUID() + '/inbox/counts';
    // A session user that is not an account id is refused before anything is read.
    const notAnAccount = routes('user', []);
    expect((await notAnAccount.app.request(path)).status).toBe(403);
    expect(notAnAccount.calls).toHaveLength(0);
    // A member row that is gone, removed or bound to another user is the same not-found as a non-member.
    const unbound = routes(randomUUID(), [[{ status: 'active' }], []]);
    const refused = await unbound.app.request(path);
    expect(refused.status).toBe(404);
    expect((await refused.json()).error.code).toBe('workspace_not_found');
  });
  it('serves order reads and both catalog reads while gated order create, confirm, cancel, payment and refund stay closed', async () => {
    const path = '/api/workspaces/' + productWorkspaceId + '/products';
    expect((await setupApp().app.request(path)).status).toBe(401);
    const {
      app,
      authHandler,
      productCalls,
      createOrder,
      confirmOrder,
      cancelOrder,
      listOrders,
      readOrder,
      recordLedgerEntry,
    } = setupApp(randomUUID());
    expect((await app.request(path.replace(productWorkspaceId, randomUUID()))).status).toBe(404);
    expect(productCalls).toHaveLength(0);
    const ordersPath = path.replace('/products', '/orders');
    expect((await app.request(ordersPath.replace(productWorkspaceId, randomUUID()))).status).toBe(
      404
    );
    expect(listOrders).not.toHaveBeenCalled();
    const orderList = await app.request(ordersPath);
    expect(orderList.status).toBe(200);
    expect(await orderList.json()).toEqual({ items: [], nextCursor: null });
    const orderDetail = await app.request(ordersPath + '/' + productWorkspaceOrderId);
    expect(orderDetail.status).toBe(200);
    expect(await orderDetail.json()).toEqual({ order: { id: productWorkspaceOrderId } });
    expect((await app.request(ordersPath + '/' + randomUUID())).status).toBe(404);
    expect(readOrder).toHaveBeenCalledTimes(2);
    for (const suffix of ['', '/variants']) {
      const result = await app.request(path + suffix);
      expect(result.status).toBe(200);
      expect(await result.json()).toEqual({ items: [], cursor: null });
    }
    const gated = await app.request(ordersPath, { method: 'POST' });
    expect(gated.status).toBe(503);
    expect(createOrder).not.toHaveBeenCalled();
    const gatedConfirm = await app.request(
      ordersPath + '/' + productWorkspaceOrderId + '/confirm',
      {
        method: 'POST',
      }
    );
    expect(gatedConfirm.status).toBe(503);
    expect(confirmOrder).not.toHaveBeenCalled();
    const gatedCancel = await app.request(ordersPath + '/' + productWorkspaceOrderId + '/cancel', {
      method: 'POST',
    });
    expect(gatedCancel.status).toBe(503);
    expect(cancelOrder).not.toHaveBeenCalled();
    for (const segment of ['payments', 'refunds']) {
      const gatedLedger = await app.request(
        ordersPath + '/' + productWorkspaceOrderId + '/' + segment,
        { method: 'POST' }
      );
      expect(gatedLedger.status).toBe(503);
      expect(await gatedLedger.json()).toMatchObject({
        error: { code: 'service_unavailable', message: LEDGER_MESSAGES.RECORDING_DISABLED },
      });
      // The ledger endpoints accept POST only, so a read of the same path is never served.
      expect(
        (await app.request(ordersPath + '/' + productWorkspaceOrderId + '/' + segment)).status
      ).toBeGreaterThanOrEqual(400);
    }
    expect(recordLedgerEntry).not.toHaveBeenCalled();
    expect(authHandler).not.toHaveBeenCalled();
  });

  it.each([
    { catalogEnabled: true, ordersEnabled: false },
    { catalogEnabled: false, ordersEnabled: true },
  ])('keeps the catalog and order write gates independent (%j)', async (gates) => {
    const { app, createProduct, createOrder, confirmOrder, cancelOrder, recordLedgerEntry } =
      setupApp(randomUUID(), { ...gates, role: WorkspaceRole.OWNER });
    const base = '/api/workspaces/' + productWorkspaceId;
    const orderBase = base + '/orders/' + productWorkspaceOrderId;
    const targets = [
      { path: base + '/products', open: gates.catalogEnabled },
      { path: base + '/orders', open: gates.ordersEnabled },
      { path: orderBase + '/confirm', open: gates.ordersEnabled },
      { path: orderBase + '/cancel', open: gates.ordersEnabled },
      { path: orderBase + '/payments', open: gates.ordersEnabled },
      { path: orderBase + '/refunds', open: gates.ordersEnabled },
    ];
    for (const { path, open } of targets) {
      const result = await app.request(path, { method: 'POST' });
      // A closed gate answers 503; an open one passes it (here to validation or, for confirm, the stub service).
      expect(result.status === 503).toBe(!open);
    }
    // Only the confirm and cancel routes have no body to refuse, so an open order gate reaches each service once.
    expect(confirmOrder).toHaveBeenCalledTimes(gates.ordersEnabled ? 1 : 0);
    expect(cancelOrder).toHaveBeenCalledTimes(gates.ordersEnabled ? 1 : 0);
    for (const service of [createProduct, createOrder, recordLedgerEntry]) {
      expect(service).not.toHaveBeenCalled();
    }
  });

  it.each(['GET', 'POST'])('closes the starter public /auth endpoint for %s', async (method) => {
    const { app, authHandler } = setupApp();

    expect((await app.request('/auth', { method })).status).toBe(404);
    expect(authHandler).not.toHaveBeenCalled();
  });

  it('passes auth requests through and permits cookies for the web app', async () => {
    const { app, authHandler } = setupApp();

    const result = await app.request('/api/auth/sign-in/email-otp', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'test-only@example.test', code: '123456' }),
    });

    expect(result.status).toBe(200);
    expect(result.headers.get('Access-Control-Allow-Origin')).toBe(origin);
    expect(result.headers.get('Access-Control-Allow-Credentials')).toBe('true');
    expect(authHandler).toHaveBeenCalledTimes(1);
  });

  it('serves the admin list only under the auth prefix', async () => {
    const { app, authHandler } = setupApp();

    expect((await app.request('/api/auth/admin/users')).status).toBe(401);
    expect((await app.request('/api/admin/users')).status).toBe(404);
    expect(authHandler).not.toHaveBeenCalled();
  });

  it('denies CORS to origins outside the allowlist', async () => {
    const { app } = setupApp();

    const result = await app.request('/api/auth/get-session', {
      headers: { Origin: 'https://other.example' },
    });

    expect(result.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('keeps the health check accessible without a session', async () => {
    const { app } = setupApp();

    expect(await (await app.request('/health')).json()).toEqual({ status: 'ok' });
  });
});
