import { randomUUID } from 'node:crypto';

import { API_ERROR_CODES, WorkspaceRole } from '@repo/contracts';
import { customers, orders, productVariants, products, type Database } from '@repo/database';
import { eq } from 'drizzle-orm';

// Test-only reach into the client package's individual wrapper modules (see utils/apiClientHarness.ts).
import { adjustStock } from '../../../../packages/api-client/src/adjustStock';
import { createOrder } from '../../../../packages/api-client/src/createOrder';
import {
  createProduct,
  isSkuConflictError,
  type CreateProductInput,
} from '../../../../packages/api-client/src/createProduct';
import { ApiError } from '../../../../packages/api-client/src/errors';
import { createIdempotencyKey } from '../../../../packages/api-client/src/idempotencyKeys';
import { getOrderDetail } from '../../../../packages/api-client/src/orderDetail';
import {
  approveOrderReturn,
  confirmOrder,
  deliverOrder,
  packOrder,
  processOrder,
  receiveOrderReturn,
  recordOrderPayment,
  recordOrderRefund,
  requestOrderReturn,
  restockOrderReturn,
  shipOrder,
  unpackOrder,
} from '../../../../packages/api-client/src/orderLifecycle';
import { getStockHistory } from '../../../../packages/api-client/src/stockHistory';
import { getWorkspaceWriteCapabilities } from '../../../../packages/api-client/src/workspaceWriteCapabilities';
import {
  createClientHarness,
  snapshotWorld,
  type ClientHarness,
  type HarnessGates,
} from '../utils/apiClientHarness';
import { addCatalogMember, catalogTenant, type CatalogActor } from '../utils/productFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

// Distinct from apiClientAcceptance.test.ts: every case here makes a write fail on purpose and proves, through the
// real typed wrappers over a real Postgres, that nothing was half-applied, that no key was burned, and that the
// corrected retry then works exactly once. All data is synthetic.
const UNIT_PRICE_MINOR = 129900;
const TAX_BASIS_POINTS = 500;
// The rollback journeys create orders, so they open the separate manual create gate explicitly; it is never a default.
const ALL_GATES_OPEN: HarnessGates = { orders: true, manual: true, catalog: true, stock: true };
const SHIPPING_ADDRESS = {
  recipientName: 'TEST-ONLY Recipient',
  phone: '+12025550100',
  line1: 'TEST-ONLY Address Line',
  city: 'TEST-ONLY City',
  state: 'TEST-ONLY State',
  postalCode: '999999',
  country: 'IN',
};

type ActorClient = ReturnType<ClientHarness['clientFor']>;
type Shop = { customerId: string; variantA: string; variantB: string };

describe('rollback and refusal acceptance through the typed wrappers over a real Postgres', () => {
  let test: TestDatabase;
  let db: Database;
  let seller: CatalogActor;
  let agent: CatalogActor;
  let rival: CatalogActor;

  beforeAll(async () => {
    test = await createTestDatabase();
    db = test.db;
  });
  afterAll(async () => {
    await test?.dispose();
  });
  beforeEach(async () => {
    await test.truncateAll();
    seller = await catalogTenant(db, WorkspaceRole.ADMIN);
    agent = await addCatalogMember(db, seller.workspaceId, WorkspaceRole.AGENT);
    rival = await catalogTenant(db, WorkspaceRole.ADMIN);
  });

  /** Builds the in-process API for the given gates and the signed-in clients these cases need. */
  function setup(gates: HarnessGates = ALL_GATES_OPEN) {
    const harness = createClientHarness(db, gates);
    return {
      admin: harness.clientFor(seller),
      agentSide: harness.clientFor(agent),
      rivalSide: harness.clientFor(rival),
    };
  }

  /** The wrapper scope for an order in the seller's workspace. */
  function scopeOf(orderId: string) {
    return { workspaceId: seller.workspaceId, orderId };
  }

  /** A two-variant product body with the given SKUs, as the product form would send it. */
  function twoVariantInput(skuA: string, skuB: string): CreateProductInput {
    const variant = (label: string, sku: string) => ({
      label,
      sku,
      salePriceMinor: UNIT_PRICE_MINOR,
      purchasePriceMinor: 70000,
      taxBasisPoints: TAX_BASIS_POINTS,
    });
    return {
      name: 'TEST-ONLY Cotton kurta',
      variants: [variant('M / Blue', skuA), variant('L / Blue', skuB)],
    };
  }

  /** Creates the seller's two-variant product and a customer, stocking each variant through the stock wrapper. */
  async function seedShop(admin: ActorClient, stockA: number, stockB: number): Promise<Shop> {
    const created = await createProduct(
      admin.client,
      seller.workspaceId,
      twoVariantInput(`KUR-${randomUUID().slice(0, 8)}`, `KUR-${randomUUID().slice(0, 8)}`),
      { idempotencyKey: createIdempotencyKey() }
    );
    const [variantA, variantB] = created.product.variants.map((variant) => variant.id) as [
      string,
      string,
    ];
    for (const [variantId, quantity] of [
      [variantA, stockA],
      [variantB, stockB],
    ] as const) {
      await adjustStock(
        admin.client,
        { workspaceId: seller.workspaceId, variantId },
        { quantity, reason: 'Opening stock count' },
        { idempotencyKey: createIdempotencyKey() }
      );
    }
    const [customer] = await db
      .insert(customers)
      .values({
        workspaceId: seller.workspaceId,
        displayName: 'TEST-ONLY Asha Acceptance',
        phoneE164: '+12025550142',
      })
      .returning();
    return { customerId: customer!.id, variantA, variantB };
  }

  /** Creates an order of the given lines through the real create wrapper. */
  function placeOrder(
    side: ActorClient,
    shop: Shop,
    lines: { variantId: string; quantity: number }[],
    idempotencyKey: string = createIdempotencyKey()
  ) {
    return createOrder(
      side.client,
      seller.workspaceId,
      {
        customerId: shop.customerId,
        lines: lines.map((line) => ({ ...line, discountMinor: 0 })),
        shippingMinor: 0,
        shippingAddress: SHIPPING_ADDRESS,
      },
      { idempotencyKey }
    );
  }

  /** The variant's stock counts straight from the table, independent of the API. */
  async function stockLevel(variantId: string) {
    const [row] = await db
      .select({ onHand: productVariants.onHand, reserved: productVariants.reserved })
      .from(productVariants)
      .where(eq(productVariants.id, variantId));
    return row!;
  }

  /** The stock movement kinds and quantities recorded so far, sorted. */
  async function movements() {
    const snapshot = await snapshotWorld(db);
    return snapshot.movements.map((row) => `${row.kind}:${row.quantity}`).sort();
  }

  /** Runs a wrapper call that must be refused, and returns the ApiError after checking its status and optional code. */
  async function expectApiError(work: Promise<unknown>, status: number, code?: string) {
    const error = await work.then(
      () => null,
      (thrown: unknown) => thrown
    );
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status, ...(code ? { code } : {}) });
    return error as ApiError;
  }

  /** Walks an order from confirmed to a received return, so a restock can be tried. */
  async function deliverAndReceiveReturn(side: ActorClient, orderId: string) {
    const scope = scopeOf(orderId);
    await processOrder(side.client, scope);
    const detail = await getOrderDetail(side.client, scope);
    await packOrder(side.client, scope, detail.version);
    await shipOrder(side.client, scope);
    await deliverOrder(side.client, scope);
    await requestOrderReturn(side.client, scope);
    await approveOrderReturn(side.client, scope);
    await receiveOrderReturn(side.client, scope);
  }

  it('refuses a confirm when one of two lines is short, reserves nothing, then confirms both lines once after the seller adds stock', async () => {
    const { admin, agentSide } = setup();
    const shop = await seedShop(admin, 10, 2);
    const { order } = await placeOrder(agentSide, shop, [
      { variantId: shop.variantA, quantity: 2 },
      { variantId: shop.variantB, quantity: 5 },
    ]);
    const scope = scopeOf(order.id);
    const before = await snapshotWorld(db);

    const refused = await expectApiError(
      confirmOrder(agentSide.client, scope),
      422,
      API_ERROR_CODES.VALIDATION_FAILED
    );
    // Only the short line is named; the line with enough stock is not blamed and not reserved.
    expect(Object.keys(refused.fields ?? {})).toEqual(['lines.1.quantity']);
    expect(await snapshotWorld(db)).toEqual(before);
    expect(await stockLevel(shop.variantA)).toEqual({ onHand: 10, reserved: 0 });
    expect(await stockLevel(shop.variantB)).toEqual({ onHand: 2, reserved: 0 });
    expect((await getOrderDetail(agentSide.client, scope)).status).toBe('new');

    // The seller tops up the short variant, and the very same confirm now reserves every line exactly once.
    await adjustStock(
      admin.client,
      { workspaceId: seller.workspaceId, variantId: shop.variantB },
      { quantity: 10, reason: 'Found stock' },
      { idempotencyKey: createIdempotencyKey() }
    );
    const confirmed = await confirmOrder(agentSide.client, scope);
    expect(confirmed.status).toBe('confirmed');
    expect(await stockLevel(shop.variantA)).toEqual({ onHand: 10, reserved: 2 });
    expect(await stockLevel(shop.variantB)).toEqual({ onHand: 12, reserved: 5 });
    expect(await movements()).toEqual(
      ['adjustment:10', 'adjustment:2', 'adjustment:10', 'reserve:2', 'reserve:5'].sort()
    );

    const settled = await snapshotWorld(db);
    expect(await confirmOrder(agentSide.client, scope)).toEqual(confirmed);
    expect(await snapshotWorld(db)).toEqual(settled);
  });

  it('refuses an overpayment and a refund above the net paid without writing, and keeps each key usable for the corrected amount', async () => {
    const { admin, agentSide } = setup();
    const shop = await seedShop(admin, 10, 10);
    const { order } = await placeOrder(agentSide, shop, [
      { variantId: shop.variantA, quantity: 1 },
    ]);
    const scope = scopeOf(order.id);
    await confirmOrder(agentSide.client, scope);
    const total = order.totals.totalMinor;

    const beforePay = await snapshotWorld(db);
    const overpaid = await expectApiError(
      recordOrderPayment(
        agentSide.client,
        scope,
        { amountMinor: total + 1, method: 'upi' },
        'retry-pay'
      ),
      422,
      API_ERROR_CODES.VALIDATION_FAILED
    );
    expect(Object.keys(overpaid.fields ?? {})).toEqual(['amountMinor']);
    expect(await snapshotWorld(db)).toEqual(beforePay);
    expect((await getOrderDetail(agentSide.client, scope)).paymentStatus).toBe('unpaid');

    // The refused attempt did not burn its key: the corrected amount under the same key is recorded, once.
    const body = { amountMinor: 1000, method: 'upi' as const };
    const recorded = await recordOrderPayment(agentSide.client, scope, body, 'retry-pay');
    expect(recorded.replayed).toBe(false);
    expect(recorded.ledger).toMatchObject({ paidMinor: 1000, paymentStatus: 'partially_paid' });
    const afterPay = await snapshotWorld(db);
    expect(afterPay.payments).toHaveLength(1);
    expect((await recordOrderPayment(agentSide.client, scope, body, 'retry-pay')).replayed).toBe(
      true
    );
    // The key now belongs to the corrected request; the refused body can never be replayed under it.
    await expectApiError(
      recordOrderPayment(
        agentSide.client,
        scope,
        { amountMinor: total + 1, method: 'upi' },
        'retry-pay'
      ),
      409,
      API_ERROR_CODES.IDEMPOTENCY_CONFLICT
    );
    expect(await snapshotWorld(db)).toEqual(afterPay);

    // The same holds for a refund larger than the money received.
    await expectApiError(
      recordOrderRefund(admin.client, scope, { amountMinor: 1001, method: 'upi' }, 'retry-refund'),
      422,
      API_ERROR_CODES.VALIDATION_FAILED
    );
    expect(await snapshotWorld(db)).toEqual(afterPay);
    const refunded = await recordOrderRefund(
      admin.client,
      scope,
      { amountMinor: 500, method: 'upi' },
      'retry-refund'
    );
    expect(refunded.replayed).toBe(false);
    expect(refunded.ledger).toMatchObject({ paidMinor: 1000, refundedMinor: 500, netMinor: 500 });
    expect((await snapshotWorld(db)).payments).toHaveLength(2);
  });

  it('refuses an order whose second line belongs to another workspace, writes no order or number, and creates it once when the same key is retried corrected', async () => {
    const { admin, rivalSide } = setup();
    const shop = await seedShop(admin, 10, 10);
    const rivalProduct = await createProduct(
      rivalSide.client,
      rival.workspaceId,
      twoVariantInput(`KUR-${randomUUID().slice(0, 8)}`, `KUR-${randomUUID().slice(0, 8)}`),
      { idempotencyKey: createIdempotencyKey() }
    );
    const foreignVariant = rivalProduct.product.variants[0]!.id;
    const before = await snapshotWorld(db);
    const sentBefore = admin.requests.length;

    await expectApiError(
      placeOrder(
        admin,
        shop,
        [
          { variantId: shop.variantA, quantity: 1 },
          { variantId: foreignVariant, quantity: 1 },
        ],
        'create-retry'
      ),
      422,
      API_ERROR_CODES.VALIDATION_FAILED
    );
    expect(await snapshotWorld(db)).toEqual(before);

    // A line the wrapper can see is invalid is refused before anything is sent.
    await expect(
      placeOrder(admin, shop, [{ variantId: shop.variantA, quantity: 0 }], 'create-zero')
    ).rejects.toThrow();
    expect(
      admin.requests.slice(sentBefore).filter((request) => request.method === 'POST')
    ).toHaveLength(1);
    expect(await snapshotWorld(db)).toEqual(before);

    // The same key, corrected, creates exactly one order and does not skip an order number.
    const created = await placeOrder(
      admin,
      shop,
      [
        { variantId: shop.variantA, quantity: 1 },
        { variantId: shop.variantB, quantity: 1 },
      ],
      'create-retry'
    );
    expect(created.replayed).toBe(false);
    const rows = await db.select().from(orders).where(eq(orders.workspaceId, seller.workspaceId));
    expect(rows.map((row) => row.orderSequence)).toEqual([1]);
    expect(created.order.items).toHaveLength(2);
  });

  it('refuses a stock removal below what is reserved with zero writes, keeps its key usable, and lets the gate answer first when stock adjustment is off', async () => {
    const { admin, agentSide } = setup();
    const shop = await seedShop(admin, 10, 10);
    const { order } = await placeOrder(agentSide, shop, [
      { variantId: shop.variantA, quantity: 3 },
    ]);
    await confirmOrder(agentSide.client, scopeOf(order.id));
    const scope = { workspaceId: seller.workspaceId, variantId: shop.variantA };
    const before = await snapshotWorld(db);
    const historyBefore = await getStockHistory(admin.client, seller.workspaceId, {
      variantId: shop.variantA,
    });

    const refused = await expectApiError(
      adjustStock(
        admin.client,
        scope,
        { quantity: -8, reason: 'Damaged stock' },
        { idempotencyKey: 'below-reserved' }
      ),
      409,
      API_ERROR_CODES.STOCK_CONFLICT
    );
    expect(Object.keys(refused.fields ?? {})).toEqual(['quantity']);
    expect(await snapshotWorld(db)).toEqual(before);
    expect(await stockLevel(shop.variantA)).toEqual({ onHand: 10, reserved: 3 });
    expect(
      await getStockHistory(admin.client, seller.workspaceId, { variantId: shop.variantA })
    ).toEqual(historyBefore);

    // The refusal did not burn the key: a removal that leaves the reservation intact is applied once.
    const allowed = await adjustStock(
      admin.client,
      scope,
      { quantity: -7, reason: 'Damaged stock' },
      { idempotencyKey: 'below-reserved' }
    );
    expect(allowed.replayed).toBe(false);
    expect(await stockLevel(shop.variantA)).toEqual({ onHand: 3, reserved: 3 });
    const settled = await snapshotWorld(db);
    await expectApiError(
      adjustStock(
        admin.client,
        scope,
        { quantity: -8, reason: 'Damaged stock' },
        { idempotencyKey: 'below-reserved' }
      ),
      409,
      API_ERROR_CODES.IDEMPOTENCY_CONFLICT
    );
    expect(await snapshotWorld(db)).toEqual(settled);

    // With the stock gate off the gate answers before the request is judged, and the capability says the same.
    const closed = createClientHarness(db, { orders: true, catalog: true, stock: false }).clientFor(
      seller
    );
    await expectApiError(
      adjustStock(
        closed.client,
        scope,
        { quantity: -8, reason: 'Damaged stock' },
        { idempotencyKey: createIdempotencyKey() }
      ),
      503,
      API_ERROR_CODES.SERVICE_UNAVAILABLE
    );
    expect(await getWorkspaceWriteCapabilities(closed.client, seller.workspaceId)).toMatchObject({
      canAdjustStock: false,
    });
    expect(await snapshotWorld(db)).toEqual(settled);
  });

  it('rolls back a two-variant product when the second SKU is taken, then creates it once when the same key is retried with a free SKU', async () => {
    const { admin } = setup();
    const taken = `KUR-TAKEN-${randomUUID().slice(0, 8)}`;
    await createProduct(
      admin.client,
      seller.workspaceId,
      twoVariantInput(taken, `KUR-${randomUUID().slice(0, 8)}`),
      {
        idempotencyKey: createIdempotencyKey(),
      }
    );
    const before = await snapshotWorld(db);
    const fresh = `KUR-FRESH-${randomUUID().slice(0, 8)}`;

    const refused = await expectApiError(
      createProduct(admin.client, seller.workspaceId, twoVariantInput(fresh, taken), {
        idempotencyKey: 'product-retry',
      }),
      409,
      API_ERROR_CODES.SKU_CONFLICT
    );
    expect(isSkuConflictError(refused)).toBe(true);
    // Neither the product nor its already-valid first variant nor an idempotency record survives.
    expect(await snapshotWorld(db)).toEqual(before);
    expect(await db.select().from(products)).toHaveLength(1);

    const created = await createProduct(
      admin.client,
      seller.workspaceId,
      twoVariantInput(fresh, `KUR-FREE-${randomUUID().slice(0, 8)}`),
      { idempotencyKey: 'product-retry' }
    );
    expect(created.replayed).toBe(false);
    expect(created.product.variants).toHaveLength(2);
    const after = await snapshotWorld(db);
    expect(after.products).toHaveLength(2);
    expect(after.variants).toHaveLength(4);
    expect(after.productCreateKeys).toHaveLength(2);
  });

  it('refuses a two-line restock when one line exceeds what was deducted, restocks neither line, then restocks both once', async () => {
    const { admin, agentSide } = setup();
    const shop = await seedShop(admin, 10, 10);
    const { order } = await placeOrder(agentSide, shop, [
      { variantId: shop.variantA, quantity: 2 },
      { variantId: shop.variantB, quantity: 3 },
    ]);
    await confirmOrder(agentSide.client, scopeOf(order.id));
    await deliverAndReceiveReturn(agentSide, order.id);
    const lineA = order.items.find((item) => item.variantId === shop.variantA)!.lineId;
    const lineB = order.items.find((item) => item.variantId === shop.variantB)!.lineId;
    const scope = scopeOf(order.id);
    const before = await snapshotWorld(db);

    const refused = await expectApiError(
      restockOrderReturn(agentSide.client, scope, [
        { orderItemId: lineA, quantity: 1 },
        { orderItemId: lineB, quantity: 4 },
      ]),
      422,
      API_ERROR_CODES.VALIDATION_FAILED
    );
    expect(refused.fields).toBeDefined();
    // The valid first line is not restocked on its own: the request is all or nothing.
    expect(await snapshotWorld(db)).toEqual(before);
    expect(await stockLevel(shop.variantA)).toEqual({ onHand: 8, reserved: 0 });
    expect(await stockLevel(shop.variantB)).toEqual({ onHand: 7, reserved: 0 });
    expect((await movements()).filter((entry) => entry.startsWith('restock'))).toEqual([]);

    const restocked = await restockOrderReturn(agentSide.client, scope, [
      { orderItemId: lineA, quantity: 1 },
      { orderItemId: lineB, quantity: 2 },
    ]);
    expect(restocked.restocked).toHaveLength(2);
    expect(await stockLevel(shop.variantA)).toEqual({ onHand: 9, reserved: 0 });
    expect(await stockLevel(shop.variantB)).toEqual({ onHand: 9, reserved: 0 });
    expect((await movements()).filter((entry) => entry.startsWith('restock'))).toEqual([
      'restock:1',
      'restock:2',
    ]);

    const settled = await snapshotWorld(db);
    await restockOrderReturn(agentSide.client, scope, [
      { orderItemId: lineA, quantity: 1 },
      { orderItemId: lineB, quantity: 2 },
    ]);
    expect(await snapshotWorld(db)).toEqual(settled);
  });

  it('refuses a stale pack and a stale unpack with 409 and zero writes, then lets the current version unpack', async () => {
    const { admin, agentSide } = setup();
    const shop = await seedShop(admin, 10, 10);
    const { order } = await placeOrder(agentSide, shop, [
      { variantId: shop.variantA, quantity: 1 },
    ]);
    const scope = scopeOf(order.id);
    const confirmed = await confirmOrder(agentSide.client, scope);
    const processed = await processOrder(agentSide.client, scope);
    const packed = await packOrder(agentSide.client, scope, processed.version);
    expect(packed.version).toBeGreaterThan(processed.version);
    const before = await snapshotWorld(db);

    // Versions older than the committed pack are refused, whether they come from a pack or an unpack.
    await expectApiError(
      packOrder(agentSide.client, scope, confirmed.version),
      409,
      API_ERROR_CODES.ORDER_VERSION_CONFLICT
    );
    await expectApiError(
      unpackOrder(agentSide.client, scope, processed.version),
      409,
      API_ERROR_CODES.ORDER_VERSION_CONFLICT
    );
    expect(await snapshotWorld(db)).toEqual(before);
    expect((await getOrderDetail(agentSide.client, scope)).fulfilmentStatus).toBe('packed');

    const unpacked = await unpackOrder(agentSide.client, scope, packed.version);
    expect(unpacked.fulfilmentStatus).not.toBe('packed');
    // Repeating that exact unpack is a safe replay: the same answer, and nothing is written a second time.
    const settled = await snapshotWorld(db);
    expect(await unpackOrder(agentSide.client, scope, packed.version)).toEqual(unpacked);
    expect(await snapshotWorld(db)).toEqual(settled);
  });
});
