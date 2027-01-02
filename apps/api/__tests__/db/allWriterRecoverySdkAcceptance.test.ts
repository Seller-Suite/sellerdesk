import { createHash, randomUUID } from 'node:crypto';

import {
  operationRecoveryFingerprintPreimage,
  permissionsForRole,
  WorkspaceRole,
  type OperationRecoveryKind,
  type OperationRecoveryToken,
} from '@repo/contracts';
import {
  auditEvents,
  operationRecoveryReceipts,
  orderItems,
  orderPaymentEntries,
  orders,
  productCreateRequests,
  products,
  productVariants,
  stockAdjustmentRequests,
  stockMovements,
  workspaceMembers,
  type Database,
} from '@repo/database';
import { eq } from 'drizzle-orm';

import {
  createManualOrder,
  createRegisteredManualOrder,
} from '../../src/modules/orders/createOrder';
import type { CreateOrderRequest } from '../../src/modules/orders/types';
import { hashOrderRequest, normalizeOrderInput } from '../../src/modules/orders/utils';
import { recordLedgerEntry } from '../../src/modules/orderPayments/recordLedgerEntry';
import type { RecordLedgerEntryRequest } from '../../src/modules/orderPayments/types';
import { hashLedgerRequest } from '../../src/modules/orderPayments/utils';
import {
  adjustRegisteredStock,
  adjustStock,
} from '../../src/modules/productManagement/adjustStock';
import { createProduct } from '../../src/modules/productManagement/createProduct';
import { createRegisteredProduct } from '../../src/modules/productManagement/createRegisteredProduct';
import { catalogWritePolicy } from '../../src/modules/productManagement/policy';
import {
  adjustStockInputSchema,
  createProductInputSchema,
} from '../../src/modules/productManagement/schema';
import {
  hashProductRequest,
  hashStockAdjustmentRequest,
} from '../../src/modules/productManagement/utils';
import type { RecoveryActor } from '../../src/modules/operationRecovery/service';
import { createOrder, orderTenant, type OrderTenant } from '../utils/orderFixtures';
import { createRecoveryReadHarness } from '../utils/recoverySdkHarness';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

/** Every adapter uses its actual canonical request hashing and actual staged writer, not a mocked writer HTTP endpoint. */
type Adapter = {
  kind: OperationRecoveryKind;
  hash: string;
  registered: (token: OperationRecoveryToken) => Promise<unknown>;
  aware: (key: string) => Promise<unknown>;
};
const product = {
  name: 'TEST-ONLY linked recovery product',
  variants: [{ label: 'M', sku: 'SDK-RECOVERY-M', salePriceMinor: 1200, purchasePriceMinor: 700 }],
};
const stock = { quantity: 3, reason: '  TEST-ONLY supplier carton  ' };

function tokenFor(adapter: Adapter, operationId: string): OperationRecoveryToken {
  return {
    operationId,
    fingerprint: createHash('sha256')
      .update(operationRecoveryFingerprintPreimage(adapter.kind, operationId, adapter.hash))
      .digest('hex'),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('all five actual staged registered writer adapters via recovery SDK and disposable PostgreSQL', () => {
  let test: TestDatabase;
  let db: Database;
  let tenant: OrderTenant;
  let actor: RecoveryActor;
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
    actor = {
      workspaceId: tenant.workspaceId,
      memberId: tenant.memberId,
      userId: tenant.userId,
      permissions: permissionsForRole(WorkspaceRole.ADMIN),
    };
    orderId = (await createOrder(db, tenant)).order.id;
    // Real positive ledger position for a potential refund; ordinary legacy key, no recovery receipt.
    await recordLedgerEntry(db, {
      ...actor,
      orderId,
      idempotencyKey: 'synthetic-seed-payment',
      input: { kind: 'payment', amountMinor: 6000, method: 'upi' },
    });
  });

  function adapters(): Adapter[] {
    const { workspaceId, memberId } = actor;
    const manual = (key: string): CreateOrderRequest => ({
      ...actor,
      idempotencyKey: key,
      input: {
        customerId: tenant.customerId,
        fulfilmentMethod: 'pickup',
        lines: [{ variantId: tenant.variantId, quantity: 1, discountMinor: 0 }],
        shippingMinor: 0,
      },
    });
    const ledger = (kind: 'payment' | 'refund', key: string): RecordLedgerEntryRequest => ({
      ...actor,
      orderId,
      idempotencyKey: key,
      input: { kind, amountMinor: kind === 'payment' ? 1000 : 200, method: 'upi' },
    });
    const ledgerAdapter = (kind: 'payment' | 'refund'): Adapter => ({
      kind: kind === 'payment' ? 'payment_record' : 'refund_record',
      hash: hashLedgerRequest(workspaceId, memberId, orderId, ledger(kind, 'unused').input),
      registered: (token) =>
        recordLedgerEntry(db, ledger(kind, token.operationId), { enabled: true, token }),
      aware: (key) =>
        recordLedgerEntry(db, ledger(kind, key), {
          enabled: false,
          legacyKeyMode: 'recovery-aware',
        }),
    });
    return [
      {
        kind: 'product_create',
        hash: hashProductRequest(workspaceId, memberId, createProductInputSchema.parse(product)),
        registered: (token) =>
          createRegisteredProduct(db, { actor, input: product, token }, catalogWritePolicy),
        aware: (key) =>
          createProduct(db, { actor, idempotencyKey: key, input: product }, catalogWritePolicy, {
            legacyKeyMode: 'recovery-aware',
          }),
      },
      {
        kind: 'stock_adjustment',
        hash: hashStockAdjustmentRequest(
          workspaceId,
          memberId,
          tenant.variantId,
          adjustStockInputSchema.parse(stock)
        ),
        registered: (token) =>
          adjustRegisteredStock(db, { actor, variantId: tenant.variantId, input: stock, token }),
        aware: (key) =>
          adjustStock(
            db,
            { actor, variantId: tenant.variantId, idempotencyKey: key, input: stock },
            catalogWritePolicy,
            { legacyKeyMode: 'recovery-aware' }
          ),
      },
      {
        kind: 'manual_order_create',
        hash: hashOrderRequest(workspaceId, memberId, normalizeOrderInput(manual('unused').input)),
        registered: (token) => createRegisteredManualOrder(db, manual(token.operationId), token),
        aware: (key) => createManualOrder(db, manual(key), { recovery: 'recovery-aware' }),
      },
      ledgerAdapter('payment'),
      ledgerAdapter('refund'),
    ];
  }

  async function businessSnapshot() {
    return {
      audit: await db.select().from(auditEvents).orderBy(auditEvents.id),
      products: await db.select().from(products).orderBy(products.id),
      variants: await db.select().from(productVariants).orderBy(productVariants.id),
      productKeys: await db
        .select()
        .from(productCreateRequests)
        .orderBy(productCreateRequests.workspaceId, productCreateRequests.idempotencyKey),
      stockKeys: await db
        .select()
        .from(stockAdjustmentRequests)
        .orderBy(stockAdjustmentRequests.workspaceId, stockAdjustmentRequests.idempotencyKey),
      movements: await db.select().from(stockMovements).orderBy(stockMovements.id),
      orders: await db.select().from(orders).orderBy(orders.id),
      items: await db.select().from(orderItems).orderBy(orderItems.id),
      ledger: await db.select().from(orderPaymentEntries).orderBy(orderPaymentEntries.id),
    };
  }

  it('attests a lost product result and then a lost stock result using only SDK terminal receipts', async () => {
    const before = await businessSnapshot();
    const [productAdapter, stockAdapter] = adapters();
    const operations = [productAdapter!, stockAdapter!].map((adapter) => ({
      adapter,
      token: tokenFor(adapter, randomUUID()),
    }));
    for (const { adapter, token } of operations) {
      const wire = createRecoveryReadHarness(db, actor, adapter.kind, token);
      expect(await wire.prepare()).toEqual(wire.expected('pending'));

      // The actual registered service returns a result in-process; deliberately discard it.
      // No writer HTTP route, real external transport, or production activation exists.
      await adapter.registered(token);
      expect(await wire.status()).toEqual(wire.expected('committed'));
      expect(await wire.fence()).toEqual(wire.expected('committed'));
      await expect(adapter.registered(token)).rejects.toMatchObject({ kind: 'unavailable' });
      expect(wire.requests).toEqual(['prepare', 'status', 'fence']);
    }
    const after = await businessSnapshot();
    expect(after.products).toHaveLength(before.products.length + 1);
    expect(after.productKeys).toHaveLength(before.productKeys.length + 1);
    expect(after.stockKeys).toHaveLength(before.stockKeys.length + 1);
    expect(after.movements).toHaveLength(before.movements.length + 1);
    const productKey = after.productKeys.find(
      (row) => row.idempotencyKey === operations[0]!.token.operationId
    );
    expect(productKey).toMatchObject({ requestHash: operations[0]!.adapter.hash });
    expect(after.products.find((row) => row.id === productKey?.productId)).toMatchObject({
      name: product.name,
    });
    const stockKey = after.stockKeys.find(
      (row) => row.idempotencyKey === operations[1]!.token.operationId
    );
    expect(stockKey).toMatchObject({ requestHash: operations[1]!.adapter.hash });
    expect(after.movements.find((row) => row.id === stockKey?.movementId)).toMatchObject({
      variantId: tenant.variantId,
      quantity: 3,
      reason: 'TEST-ONLY supplier carton',
    });
    expect(after.variants.find((row) => row.id === tenant.variantId)?.onHand).toBe(13);
    expect(after.orders).toEqual(before.orders);
    expect(after.ledger).toEqual(before.ledger);
    const receipts = await db.select().from(operationRecoveryReceipts);
    expect(receipts).toHaveLength(2);
    for (const { adapter, token } of operations) {
      expect(receipts.find((row) => row.operationId === token.operationId)).toMatchObject({
        ...token,
        kind: adapter.kind,
        status: 'committed',
        workspaceId: actor.workspaceId,
        memberId: actor.memberId,
      });
    }
  });

  it('fences Product and Stock before delayed writers; held native credentials cannot dispatch after retirement', async () => {
    const before = await businessSnapshot();
    for (const adapter of adapters().slice(0, 2)) {
      const token = tokenFor(adapter, randomUUID());
      const wire = createRecoveryReadHarness(db, actor, adapter.kind, token);
      expect(await wire.prepare()).toEqual(wire.expected('pending'));
      expect(await wire.fence()).toEqual(wire.expected('definitive_not_committed'));
      await expect(adapter.registered(token)).rejects.toMatchObject({ kind: 'unavailable' });
      expect(await wire.status()).toEqual(wire.expected('definitive_not_committed'));
      const cookie = deferred<string>();
      const started = deferred<void>();
      const retired = createRecoveryReadHarness(db, actor, adapter.kind, token, {
        getCookie: () => {
          started.resolve(undefined);
          return cookie.promise;
        },
      });
      const pending = expect(retired.status()).rejects.toMatchObject({
        name: 'OperationRecoveryOpeningRetiredError',
      });
      await started.promise;
      retired.retire();
      cookie.resolve('synthetic_recovery_session=' + actor.userId);
      await pending;
      expect(retired.requests).toEqual([]);
      expect(wire.requests).toEqual(['prepare', 'fence', 'status']);
    }
    expect(await businessSnapshot()).toEqual(before);
    expect(await db.select().from(operationRecoveryReceipts)).toHaveLength(2);
  });

  it('globally reserves one canonical operation ID across every registered and legacy-aware writer domain', async () => {
    const before = await businessSnapshot();
    const all = adapters();
    expect(all.map(({ kind }) => kind)).toEqual([
      'product_create',
      'stock_adjustment',
      'manual_order_create',
      'payment_record',
      'refund_record',
    ]);
    // Each domain owns one fresh key in turn. Every other domain presents its own correct
    // fingerprint for that same key; it must never observe or adopt the owner's pending receipt.
    for (const owner of all) {
      const operationId = randomUUID();
      const original = tokenFor(owner, operationId);
      const originalWire = createRecoveryReadHarness(db, actor, owner.kind, original);
      expect(await originalWire.prepare()).toEqual(originalWire.expected('pending'));
      for (const contender of all) {
        const token = tokenFor(contender, operationId);
        for (const spelling of [operationId, operationId.toUpperCase()]) {
          await expect(contender.aware(spelling)).rejects.toMatchObject({
            kind: 'idempotency_conflict',
          });
        }
        if (contender === owner) continue;
        expect(token.fingerprint).not.toBe(original.fingerprint);
        const foreignWire = createRecoveryReadHarness(db, actor, contender.kind, token);
        expect(await foreignWire.prepare()).toEqual(foreignWire.expected('unknown'));
        expect(await foreignWire.status()).toEqual(foreignWire.expected('unknown'));
        expect(await foreignWire.fence()).toEqual(foreignWire.expected('unknown'));
        await expect(contender.registered(token)).rejects.toMatchObject({ kind: 'unavailable' });
        // Reusing the owner's fingerprint with a different canonical request is equally invalid.
        await expect(contender.registered(original)).rejects.toMatchObject({ kind: 'invalid' });
        expect(await originalWire.status()).toEqual(originalWire.expected('pending'));
        expect(foreignWire.requests).toEqual(['prepare', 'status', 'fence']);
      }
      expect(await originalWire.fence()).toEqual(originalWire.expected('definitive_not_committed'));
      await expect(owner.registered(original)).rejects.toMatchObject({ kind: 'unavailable' });
      expect(await businessSnapshot()).toEqual(before);
    }
    const receipts = await db.select().from(operationRecoveryReceipts);
    expect(receipts).toHaveLength(5);
    expect(new Set(receipts.map((row) => row.operationId)).size).toBe(5);
    expect(receipts.every((row) => row.status === 'definitive_not_committed')).toBe(true);
  });

  it('ordinary default Product and Stock legacy writes are not retroactively registered by any SDK kind', async () => {
    const all = adapters();
    const productAdapter = all.find((a) => a.kind === 'product_create')!;
    const stockAdapter = all.find((a) => a.kind === 'stock_adjustment')!;
    const productId = randomUUID();
    const stockId = randomUUID();
    await createProduct(
      db,
      { actor, idempotencyKey: productId, input: product },
      catalogWritePolicy
    );
    await adjustStock(
      db,
      { actor, variantId: tenant.variantId, idempotencyKey: stockId, input: stock },
      catalogWritePolicy
    );
    const after = await businessSnapshot();
    expect(after.productKeys.some((row) => row.idempotencyKey === productId)).toBe(true);
    expect(after.stockKeys.some((row) => row.idempotencyKey === stockId)).toBe(true);
    for (const [original, id] of [
      [productAdapter, productId],
      [stockAdapter, stockId],
    ] as const) {
      // Even the actual original canonical kind cannot adopt an old unregistered key.
      for (const contender of [original, ...all.filter((a) => a !== original)]) {
        const token = tokenFor(contender, id);
        const wire = createRecoveryReadHarness(db, actor, contender.kind, token);
        expect(await wire.prepare()).toEqual(wire.expected('unknown'));
        expect(await wire.status()).toEqual(wire.expected('unknown'));
        expect(await wire.fence()).toEqual(wire.expected('unknown'));
        expect(wire.requests).toEqual(['prepare', 'status', 'fence']);
      }
    }
    expect(await businessSnapshot()).toEqual(after);
    expect(await db.select().from(operationRecoveryReceipts)).toEqual([]);
  });
});
