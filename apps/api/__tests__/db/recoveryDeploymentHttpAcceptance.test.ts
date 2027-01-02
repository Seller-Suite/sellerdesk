import { randomUUID } from 'node:crypto';

import { WorkspaceRole } from '@repo/contracts';
import {
  orderPaymentEntries,
  orders,
  productCreateRequests,
  stockAdjustmentRequests,
  workspaceMembers,
  type Database,
} from '@repo/database';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';

import {
  createStagedRecoveryDeployment,
  type RecoveryDeploymentMode,
} from '../../src/modules/operationRecovery/stagedDeployment';
import {
  prepareOperation,
  readOperationStatus,
  fenceOperation,
} from '../../src/modules/operationRecovery/service';
import { catalogWritePolicy } from '../../src/modules/productManagement/policy';
import { createWorkspacesDependencies } from '../../src/modules/workspaces/utils';
import { createOrder, orderTenant, type OrderTenant } from '../utils/orderFixtures';
import { UNUSED_FULFILMENT_STEPS } from '../utils/fulfilmentRouteStubs';
import { FULFILMENT_CONTRACT_HEADERS } from '../utils/orderContract';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

/** Real ordinary mounted HTTP writers against disposable PG; no actual startup or live writes. */
describe('staged recovery deployment with actual legacy HTTP writers', () => {
  let test: TestDatabase;
  let db: Database;
  let tenant: OrderTenant;
  let orderId: string;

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
    await db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.ADMIN })
      .where(eq(workspaceMembers.id, tenant.memberId));
    orderId = (await createOrder(db, tenant)).order.id;
  });

  function app(mode: RecoveryDeploymentMode) {
    const { getSessionUser, findMembership } = createWorkspacesDependencies(db, async (headers) =>
      headers.get('cookie') === `synthetic_session=${tenant.userId}`
        ? { id: tenant.userId, name: 'TEST-ONLY', role: 'user' }
        : null
    );
    const routes = createStagedRecoveryDeployment({
      db,
      catalogWritePolicy,
      mode,
      getSessionUser,
      findMembership,
      order: {
        ...UNUSED_FULFILMENT_STEPS,
        createEnabled: true,
        manualCreateEnabled: true,
        listOrders: jest.fn(),
        readOrder: jest.fn(),
        confirmOrder: jest.fn(),
        cancelOrder: jest.fn(),
      },
      product: { createEnabled: true, stockAdjustEnabled: true },
      ledger: { writesEnabled: true, readPaymentHistory: jest.fn() },
      recoveryServices: { prepareOperation, readOperationStatus, fenceOperation },
    });
    return new Hono()
      .route('/', routes.orderRoutes)
      .route('/', routes.productRoutes)
      .route('/', routes.orderPaymentRoutes)
      .route('/', routes.operationRecoveryRoutes);
  }
  function writes() {
    return [
      [
        'orders',
        {
          customerId: tenant.customerId,
          fulfilmentMethod: 'pickup',
          lines: [{ variantId: tenant.variantId, quantity: 1, discountMinor: 0 }],
          shippingMinor: 0,
        },
      ],
      [
        'products',
        { name: 'TEST-ONLY rollout', variants: [{ sku: 'ROLLOUT-1', salePriceMinor: 1000 }] },
      ],
      [
        `products/variants/${tenant.variantId}/stock-adjustments`,
        { quantity: 2, reason: 'TEST-ONLY Recount' },
      ],
      [`orders/${orderId}/payments`, { amountMinor: 1000, method: 'upi' }],
      [`orders/${orderId}/refunds`, { amountMinor: 200, method: 'upi' }],
    ] as const;
  }
  function post(server: ReturnType<typeof app>, suffix: string, body: unknown, key?: string) {
    return server.request(`/api/workspaces/${tenant.workspaceId}/${suffix}`, {
      method: 'POST',
      headers: {
        ...FULFILMENT_CONTRACT_HEADERS,
        'content-type': 'application/json',
        cookie: `synthetic_session=${tenant.userId}`,
        ...(key ? { 'Idempotency-Key': key } : {}),
      },
      body: JSON.stringify(body),
    });
  }
  async function snapshot() {
    return {
      orders: await db.select().from(orders).orderBy(orders.id),
      productRequests: await db
        .select()
        .from(productCreateRequests)
        .orderBy(productCreateRequests.idempotencyKey),
      stockRequests: await db
        .select()
        .from(stockAdjustmentRequests)
        .orderBy(stockAdjustmentRequests.idempotencyKey),
      ledger: await db.select().from(orderPaymentEntries).orderBy(orderPaymentEntries.id),
    };
  }

  it('ordinary aware endpoints reject a cross-kind registered key before and after fence, without writing', async () => {
    const active = app('active');
    const draining = app('draining');
    const operationId = randomUUID();
    const token = { operationId, fingerprint: 'e'.repeat(64), expectedMemberId: tenant.memberId };
    const prepared = await post(active, 'operation-recovery/prepare', {
      ...token,
      kind: 'product_create',
    });
    expect(prepared.status).toBe(200);
    expect(await prepared.json()).toMatchObject({ status: 'pending', operationId });
    const before = await snapshot();
    for (const [path, body] of writes()) {
      const response = await post(active, path, body, operationId);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: { code: 'idempotency_conflict' } });
    }
    expect(await snapshot()).toEqual(before);
    expect(
      (await post(draining, 'operation-recovery/prepare', { ...token, kind: 'product_create' }))
        .status
    ).toBe(503);
    const status = await post(draining, 'operation-recovery/status', token);
    expect(status.status).toBe(200);
    expect(await status.json()).toMatchObject({ status: 'pending', operationId });
    const fenced = await post(draining, 'operation-recovery/fence', token);
    expect(fenced.status).toBe(200);
    expect(await fenced.json()).toMatchObject({ status: 'definitive_not_committed', operationId });
    for (const [path, body] of writes()) {
      const response = await post(draining, path, body, operationId);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: { code: 'idempotency_conflict' } });
    }
    expect(await snapshot()).toEqual(before);
  });

  it('aware deployment preserves ordinary unregistered UUID creation and exact replay for every kind', async () => {
    const aware = app('aware');
    for (const [path, body] of writes()) {
      const key = randomUUID();
      const created = await post(aware, path, body, key);
      expect(created.status).toBe(201);
      const original = await created.json();
      const before = await snapshot();
      const replay = await post(aware, path, body, key);
      expect(replay.status).toBe(200);
      expect(await replay.json()).toEqual(original);
      expect(await snapshot()).toEqual(before);
    }
  });
});
