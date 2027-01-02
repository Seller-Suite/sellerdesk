import { createHash, randomUUID } from 'node:crypto';

import {
  operationRecoveryFingerprintPreimage,
  WorkspaceRole,
  type OperationRecoveryKind,
  type RegisteredWriterCommand,
} from '@repo/contracts';
import {
  operationRecoveryReceipts,
  productCreateRequests,
  products,
  stockAdjustmentRequests,
  stockMovements,
  workspaceMembers,
  type Database,
} from '@repo/database';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';

import { createRegisteredWriterRoutes } from '../../src/modules/operationRecovery/registeredWriterRoutes';
import { dispatchRegisteredWrite } from '../../src/modules/operationRecovery/registeredWriterService';
import {
  prepareOperation,
  readOperationStatus,
  fenceOperation,
} from '../../src/modules/operationRecovery/service';
import {
  createStagedRecoveryDeployment,
  type RecoveryDeploymentMode,
} from '../../src/modules/operationRecovery/stagedDeployment';
import { catalogWritePolicy } from '../../src/modules/productManagement/policy';
import {
  adjustStockInputSchema,
  createProductInputSchema,
} from '../../src/modules/productManagement/schema';
import {
  hashProductRequest,
  hashStockAdjustmentRequest,
} from '../../src/modules/productManagement/utils';
import { createWorkspacesDependencies } from '../../src/modules/workspaces/utils';
import { orderTenant, type OrderTenant } from '../utils/orderFixtures';
import { UNUSED_FULFILMENT_STEPS } from '../utils/fulfilmentRouteStubs';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

/** Actual sibling Hono factories, actual registered/legacy writers and disposable PostgreSQL. No production startup. */
describe('combined staged recovery transport and rollout', () => {
  let test: TestDatabase;
  let db: Database;
  let tenant: OrderTenant;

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
  });

  function app(mode: RecoveryDeploymentMode, dispatchFirst: boolean, stockEnabled: boolean) {
    const { getSessionUser, findMembership } = createWorkspacesDependencies(db, async (headers) =>
      headers.get('cookie') === `synthetic=${tenant.userId}`
        ? { id: tenant.userId, name: 'TEST ONLY', role: 'user' }
        : null
    );
    const legacy = createStagedRecoveryDeployment({
      db,
      catalogWritePolicy,
      mode,
      getSessionUser,
      findMembership,
      order: {
        ...UNUSED_FULFILMENT_STEPS,
        createEnabled: false,
        manualCreateEnabled: false,
        listOrders: jest.fn(),
        readOrder: jest.fn(),
        confirmOrder: jest.fn(),
        cancelOrder: jest.fn(),
      },
      product: { createEnabled: true, stockAdjustEnabled: stockEnabled },
      ledger: { writesEnabled: false, readPaymentHistory: jest.fn() },
      recoveryServices: { prepareOperation, readOperationStatus, fenceOperation },
    });
    const dispatch = createRegisteredWriterRoutes({
      db,
      getSessionUser,
      findMembership,
      dispatch: dispatchRegisteredWrite,
      enabled: legacy.registeredDispatchEnabled,
      isKindEnabled: legacy.isRegisteredKindEnabled,
    });
    const server = new Hono()
      .route('/', legacy.orderRoutes)
      .route('/', legacy.productRoutes)
      .route('/', legacy.orderPaymentRoutes);
    return dispatchFirst
      ? server.route('/', dispatch).route('/', legacy.operationRecoveryRoutes)
      : server.route('/', legacy.operationRecoveryRoutes).route('/', dispatch);
  }

  function pair(kind: OperationRecoveryKind, hash: string) {
    const operationId = randomUUID();
    return {
      operationId,
      fingerprint: createHash('sha256')
        .update(operationRecoveryFingerprintPreimage(kind, operationId, hash))
        .digest('hex'),
      expectedMemberId: tenant.memberId,
    };
  }

  function post(server: ReturnType<typeof app>, suffix: string, body: unknown, key?: string) {
    return server.request(`/api/workspaces/${tenant.workspaceId}/${suffix}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: `synthetic=${tenant.userId}`,
        ...(key ? { 'Idempotency-Key': key } : {}),
      },
      body: JSON.stringify(body),
    });
  }

  async function recovery(
    server: ReturnType<typeof app>,
    action: string,
    body: unknown,
    status: number
  ) {
    const response = await post(server, `operation-recovery/${action}`, body);
    expect(response.status).toBe(status);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    return response.json();
  }

  async function business() {
    return {
      products: await db.select().from(products).orderBy(products.id),
      productRequests: await db
        .select()
        .from(productCreateRequests)
        .orderBy(productCreateRequests.idempotencyKey),
      stockRequests: await db
        .select()
        .from(stockAdjustmentRequests)
        .orderBy(stockAdjustmentRequests.idempotencyKey),
      movements: await db.select().from(stockMovements).orderBy(stockMovements.id),
    };
  }

  it.each([false, true])(
    'safely composes both route orders (dispatchFirst=%s), independent kind gates and drain resolution',
    async (dispatchFirst) => {
      const full = app('active', dispatchFirst, true);
      const narrow = app('active', dispatchFirst, false);
      const draining = app('draining', dispatchFirst, true);
      const off = app('off', dispatchFirst, true);
      const productInput = createProductInputSchema.parse({
        name: 'TEST ONLY combined',
        variants: [{ sku: 'COMBINED-ONLY', salePriceMinor: 1000 }],
      });
      const stockInput = adjustStockInputSchema.parse({ quantity: 2, reason: 'TEST ONLY recount' });
      const product: RegisteredWriterCommand = { kind: 'product_create', input: productInput };
      const stock: RegisteredWriterCommand = {
        kind: 'stock_adjustment',
        variantId: tenant.variantId,
        input: stockInput,
      };
      const productToken = pair(
        product.kind,
        hashProductRequest(tenant.workspaceId, tenant.memberId, productInput)
      );
      const stockToken = pair(
        stock.kind,
        hashStockAdjustmentRequest(
          tenant.workspaceId,
          tenant.memberId,
          tenant.variantId,
          stockInput
        )
      );
      const blockedToken = pair(
        stock.kind,
        hashStockAdjustmentRequest(
          tenant.workspaceId,
          tenant.memberId,
          tenant.variantId,
          stockInput
        )
      );

      for (const action of ['prepare', 'dispatch', 'status', 'fence']) {
        await recovery(off, action, { ...productToken, ...product }, 503);
      }
      expect(await db.select().from(operationRecoveryReceipts)).toEqual([]);
      const original = await business();

      // Establish a real pending stock receipt while its kind is admitted, then close only that kind.
      expect(
        await recovery(full, 'prepare', { ...stockToken, kind: stock.kind }, 200)
      ).toMatchObject({ status: 'pending' });
      await recovery(narrow, 'prepare', { ...blockedToken, kind: stock.kind }, 503);
      await recovery(narrow, 'dispatch', { ...stockToken, ...stock }, 503);
      expect(await recovery(narrow, 'status', stockToken, 200)).toMatchObject({
        status: 'pending',
        operationId: stockToken.operationId,
      });
      expect(await business()).toEqual(original);
      expect(
        (await db.select().from(operationRecoveryReceipts)).map((row) => row.operationId)
      ).toEqual([stockToken.operationId]);

      // Product is independent: actual registered writer still commits, ack contains no business body.
      expect(
        await recovery(narrow, 'prepare', { ...productToken, kind: product.kind }, 200)
      ).toMatchObject({ status: 'pending' });
      expect(await recovery(narrow, 'dispatch', { ...productToken, ...product }, 200)).toEqual({
        operationId: productToken.operationId,
        fingerprint: productToken.fingerprint,
        workspaceId: tenant.workspaceId,
        memberId: tenant.memberId,
        kind: product.kind,
        ack: 'dispatched',
      });
      expect(await recovery(narrow, 'status', productToken, 200)).toMatchObject({
        status: 'committed',
        operationId: productToken.operationId,
      });
      const committed = await business();
      expect(committed.products).toHaveLength(original.products.length + 1);
      expect(committed.productRequests).toHaveLength(original.productRequests.length + 1);
      expect(committed.stockRequests).toEqual(original.stockRequests);
      expect(committed.movements).toEqual(original.movements);

      // Drain stops both admission paths, but the exact pending and committed receipts remain resolvable.
      await recovery(draining, 'prepare', { ...blockedToken, kind: stock.kind }, 503);
      await recovery(draining, 'dispatch', { ...stockToken, ...stock }, 503);
      await recovery(draining, 'dispatch', { ...productToken, ...product }, 503);
      expect(await recovery(draining, 'status', productToken, 200)).toMatchObject({
        status: 'committed',
      });
      expect(await recovery(draining, 'fence', productToken, 200)).toMatchObject({
        status: 'committed',
      });
      expect(await recovery(draining, 'status', stockToken, 200)).toMatchObject({
        status: 'pending',
      });
      expect(await recovery(draining, 'fence', stockToken, 200)).toMatchObject({
        status: 'definitive_not_committed',
      });
      // Even if an independent old business gate is open, the aware legacy writer cannot reuse a fenced or committed key.
      expect(
        (
          await post(
            draining,
            `products/variants/${tenant.variantId}/stock-adjustments`,
            stockInput,
            stockToken.operationId
          )
        ).status
      ).toBe(409);
      expect(
        (await post(draining, 'products', productInput, productToken.operationId)).status
      ).toBe(409);
      expect(await business()).toEqual(committed);
    }
  );
});
