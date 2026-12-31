import { randomUUID } from 'node:crypto';

import {
  API_ERROR_CODES,
  ORDER_CONTRACT_ACCEPT_VALUE,
  WorkspaceRole,
  calculateOrderTotals,
} from '@repo/contracts';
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
import { asc, eq } from 'drizzle-orm';

// Test-only reach into the client package's individual wrapper modules (see utils/apiClientHarness.ts).
import { adjustStock } from '../../../../packages/api-client/src/adjustStock';
import {
  listCatalogProducts,
  listCatalogVariants,
} from '../../../../packages/api-client/src/catalog';
import { createOrder } from '../../../../packages/api-client/src/createOrder';
import {
  createProduct,
  isIdempotencyConflictError,
  isSkuConflictError,
  type CreateProductInput,
} from '../../../../packages/api-client/src/createProduct';
import {
  getCustomerDirectoryDetail,
  listCustomerDirectory,
} from '../../../../packages/api-client/src/customerDirectory';
import { searchOrderCustomers } from '../../../../packages/api-client/src/customerPicker';
import { ApiError } from '../../../../packages/api-client/src/errors';
import { createIdempotencyKey } from '../../../../packages/api-client/src/idempotencyKeys';
import { getOrderDetail } from '../../../../packages/api-client/src/orderDetail';
import {
  approveOrderReturn,
  cancelOrder,
  closeOrderReturn,
  confirmOrder,
  deliverOrder,
  packOrder,
  processOrder,
  receiveOrderReturn,
  recordOrderPayment,
  recordOrderRefund,
  rejectOrderReturn,
  requestOrderReturn,
  restockOrderReturn,
  returnOrderToOrigin,
  shipOrder,
  unpackOrder,
} from '../../../../packages/api-client/src/orderLifecycle';
import { getOrder, listOrders, searchOrders } from '../../../../packages/api-client/src/orders';
import { getPaymentHistory } from '../../../../packages/api-client/src/paymentHistory';
import { getStockHistory } from '../../../../packages/api-client/src/stockHistory';
import { getWorkspaceWriteCapabilities } from '../../../../packages/api-client/src/workspaceWriteCapabilities';
import { listWorkspaces } from '../../../../packages/api-client/src/workspaces';
import type { ApiClient } from '../../../../packages/api-client/src/client';
import {
  HARNESS_SESSION_COOKIE,
  createClientHarness,
  snapshotWorld,
  type ClientHarness,
  type HarnessGates,
} from '../utils/apiClientHarness';
import { addCatalogMember, catalogTenant, type CatalogActor } from '../utils/productFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

// All data below is synthetic: example.test addresses, +1202555 numbers and TEST-ONLY names.
const UNIT_PRICE_MINOR = 129900;
const TAX_BASIS_POINTS = 500;
const OPENING_STOCK = 10;
const CUSTOMER_NAME = 'TEST-ONLY Asha Acceptance';
const CUSTOMER_PHONE = '+12025550142';
const CUSTOMER_EMAIL = 'asha.acceptance@example.test';
const LIST_LIMIT = 25;
// The write gates are independent and chosen explicitly: the shared order-write gate, the separate manual order create
// gate, catalog (product create) and stock adjustment. Only fixtures that must create an order open `manual`.
const ALL_GATES_OPEN: HarnessGates = { orders: true, manual: true, catalog: true, stock: true };
const ALL_GATES_CLOSED: HarnessGates = {
  orders: false,
  manual: false,
  catalog: false,
  stock: false,
};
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
type OrderState = {
  status: string;
  paymentStatus: string;
  fulfilmentStatus: string;
  returnStatus: string;
};

describe('typed @repo/api-client wrappers through the real Hono routes over a real Postgres', () => {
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

  /** Builds the in-process API with both write gates on unless told otherwise, and the three signed-in clients most tests need. */
  function setup(gates: HarnessGates = ALL_GATES_OPEN) {
    const harness = createClientHarness(db, gates);
    return {
      harness,
      admin: harness.clientFor(seller),
      agentSide: harness.clientFor(agent),
      rivalSide: harness.clientFor(rival),
      anonymous: harness.clientFor(null),
    };
  }

  /** The wrapper's own scope object for an order in the seller's workspace (or the given one). */
  function scopeOf(orderId: string, workspaceId: string = seller.workspaceId) {
    return { workspaceId, orderId };
  }

  /** A valid synthetic product body with one variant, as the product form would send it. */
  function productInput(sku = `KUR-${randomUUID().slice(0, 8)}`): CreateProductInput {
    return {
      name: 'TEST-ONLY Cotton kurta',
      variants: [
        {
          label: 'M / Blue',
          sku,
          salePriceMinor: UNIT_PRICE_MINOR,
          purchasePriceMinor: 70000,
          taxBasisPoints: TAX_BASIS_POINTS,
        },
      ],
    };
  }

  /** Creates the seller's product and its opening stock through the real create and adjust wrappers. */
  async function seedProduct(admin: ActorClient, stock = OPENING_STOCK) {
    const created = await createProduct(admin.client, seller.workspaceId, productInput(), {
      idempotencyKey: createIdempotencyKey(),
    });
    expect(created.replayed).toBe(false);
    const variantId = created.product.variants[0]!.id;
    const adjusted = await adjustStock(
      admin.client,
      { workspaceId: seller.workspaceId, variantId },
      { quantity: stock, reason: 'Opening stock count' },
      { idempotencyKey: createIdempotencyKey() }
    );
    expect(adjusted.replayed).toBe(false);
    return { productId: created.product.id, variantId };
  }

  /** Inserts a synthetic customer straight into the table: the API has no customer-create route (reported gap). */
  async function seedCustomer(
    workspaceId: string = seller.workspaceId,
    overrides: Partial<typeof customers.$inferInsert> = {}
  ) {
    const [customer] = await db
      .insert(customers)
      .values({
        workspaceId,
        displayName: CUSTOMER_NAME,
        phoneE164: CUSTOMER_PHONE,
        email: CUSTOMER_EMAIL,
        ...overrides,
      })
      .returning();
    return customer!.id;
  }

  /** The seller's product, stock and customer, ready for an order. */
  async function seedShop(admin: ActorClient) {
    const product = await seedProduct(admin);
    const customerId = await seedCustomer();
    return { ...product, customerId };
  }

  /** Creates an order through the real create wrapper with a fresh key. */
  function placeOrder(
    side: ActorClient,
    shop: { customerId: string; variantId: string },
    quantity: number,
    idempotencyKey: string = createIdempotencyKey()
  ) {
    return createOrder(
      side.client,
      seller.workspaceId,
      {
        customerId: shop.customerId,
        lines: [{ variantId: shop.variantId, quantity, discountMinor: 0 }],
        shippingMinor: 0,
        shippingAddress: SHIPPING_ADDRESS,
      },
      { idempotencyKey }
    );
  }

  /** Creates and confirms an order as the given side, returning the confirmed snapshot. */
  async function createConfirmedOrder(
    side: ActorClient,
    shop: { customerId: string; variantId: string },
    quantity: number
  ) {
    const { order } = await placeOrder(side, shop, quantity);
    return confirmOrder(side.client, scopeOf(order.id));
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
    const rows = await db.select().from(stockMovements).orderBy(asc(stockMovements.createdAt));
    return rows.map((row) => `${row.kind}:${row.quantity}`).sort();
  }

  /** Runs a wrapper call that must be refused, and returns the ApiError it threw after checking status and optional code. */
  async function expectApiError(work: Promise<unknown>, status: number, code?: string) {
    const error = await work.then(
      () => null,
      (thrown: unknown) => thrown
    );
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status, ...(code ? { code } : {}) });
    return error as ApiError;
  }

  /** Joins the four independent state axes of an order into one comparable label. */
  function states(label: string, order: OrderState) {
    return [
      label,
      order.status,
      order.paymentStatus,
      order.fulfilmentStatus,
      order.returnStatus,
    ].join('|');
  }

  describe('typed reads', () => {
    it('lists only the caller’s workspaces and reports write capabilities per role and per gate', async () => {
      const { admin, agentSide, rivalSide, harness } = setup();

      expect((await listWorkspaces(admin.client)).map((item) => item.id)).toEqual([
        seller.workspaceId,
      ]);
      expect((await listWorkspaces(rivalSide.client)).map((item) => item.id)).toEqual([
        rival.workspaceId,
      ]);

      const adminCaps = await getWorkspaceWriteCapabilities(admin.client, seller.workspaceId);
      expect(adminCaps).toMatchObject({
        workspaceId: seller.workspaceId,
        memberId: seller.memberId,
        canCreateOrder: true,
        canCreateProduct: true,
        canAdjustStock: true,
      });
      const agentCaps = await getWorkspaceWriteCapabilities(agentSide.client, seller.workspaceId);
      expect(agentCaps).toMatchObject({
        memberId: agent.memberId,
        canCreateOrder: true,
        canCreateProduct: false,
        canAdjustStock: false,
      });

      // Each gate switches exactly one capability on; stock adjustment is never inferred from the catalog gate, and
      // manual order creation needs its own gate on top of the shared order-write gate (either alone leaves it off).
      const gateMatrix: [string, HarnessGates, [boolean, boolean, boolean]][] = [
        ['all closed', ALL_GATES_CLOSED, [false, false, false]],
        [
          'shared order-write gate only',
          { orders: true, manual: false, catalog: false, stock: false },
          [false, false, false],
        ],
        [
          'manual create gate only',
          { orders: false, manual: true, catalog: false, stock: false },
          [false, false, false],
        ],
        [
          'shared order-write and manual create gates',
          { orders: true, manual: true, catalog: false, stock: false },
          [true, false, false],
        ],
        [
          'product create only',
          { orders: false, manual: false, catalog: true, stock: false },
          [false, true, false],
        ],
        [
          'stock adjust only',
          { orders: false, manual: false, catalog: false, stock: true },
          [false, false, true],
        ],
      ];
      for (const [label, gates, [order, product, stock]] of gateMatrix) {
        const gated = createClientHarness(db, gates).clientFor(seller);
        expect([
          label,
          await getWorkspaceWriteCapabilities(gated.client, seller.workspaceId),
        ]).toEqual([
          label,
          expect.objectContaining({
            canCreateOrder: order,
            canCreateProduct: product,
            canAdjustStock: stock,
          }),
        ]);
      }

      // Even with its gate open, a role without products.write is never told it can adjust stock.
      const stockOpenAgent = createClientHarness(db, ALL_GATES_OPEN).clientFor(agent);
      expect(
        await getWorkspaceWriteCapabilities(stockOpenAgent.client, seller.workspaceId)
      ).toMatchObject({ canCreateProduct: false, canAdjustStock: false });
      expect(harness).toBeDefined();
    });

    it('serves catalog, picker, directory, order and stock-history reads as typed, workspace-scoped, masked data', async () => {
      const { admin, agentSide } = setup();
      const shop = await seedShop(admin);

      const productsPage = await listCatalogProducts(agentSide.client, seller.workspaceId);
      expect(productsPage.items.map((item) => item.id)).toEqual([shop.productId]);

      const variantsPage = await listCatalogVariants(agentSide.client, seller.workspaceId, {
        productId: shop.productId,
      });
      expect(variantsPage.items).toHaveLength(1);
      expect(variantsPage.items[0]).toMatchObject({
        id: shop.variantId,
        onHand: OPENING_STOCK,
        reserved: 0,
        available: OPENING_STOCK,
        salePriceMinor: UNIT_PRICE_MINOR,
      });

      const picked = await searchOrderCustomers(agentSide.client, seller.workspaceId, {
        search: 'Asha',
      });
      expect(picked.items).toEqual([
        { customerId: shop.customerId, displayName: CUSTOMER_NAME, phoneLast4: '0142' },
      ]);

      const directory = await listCustomerDirectory(agentSide.client, seller.workspaceId, {
        search: 'Asha',
      });
      expect(directory.items.map((item) => item.customerId)).toEqual([shop.customerId]);
      const detail = await getCustomerDirectoryDetail(
        agentSide.client,
        seller.workspaceId,
        shop.customerId
      );
      expect(detail.customerId).toBe(shop.customerId);
      for (const answer of [picked, directory, detail]) {
        const text = JSON.stringify(answer);
        expect(text).not.toContain(CUSTOMER_PHONE);
        expect(text).not.toContain(CUSTOMER_EMAIL);
      }

      expect(
        (await listOrders(agentSide.client, seller.workspaceId, { limit: LIST_LIMIT })).items
      ).toEqual([]);

      const history = await getStockHistory(admin.client, seller.workspaceId);
      expect(history.items).toHaveLength(1);
      expect(history.items[0]).toMatchObject({ kind: 'adjustment', onHandDelta: OPENING_STOCK });
    });
  });

  describe('order lifecycle', () => {
    it('takes a synthetic customer from catalog and stock through payment, fulfilment, return, restock and refund with the four states independent', async () => {
      const { admin, agentSide } = setup();
      const shop = await seedShop(admin);
      const quantity = 2;
      const expectedTotals = calculateOrderTotals(
        [
          {
            unitPriceMinor: UNIT_PRICE_MINOR,
            quantity,
            discountMinor: 0,
            taxBasisPoints: TAX_BASIS_POINTS,
          },
        ],
        0
      );
      expect(expectedTotals.totalMinor).toBe(272790);
      const timeline: string[] = [];

      const { order: created, replayed } = await placeOrder(
        agentSide,
        shop,
        quantity,
        'journey-create'
      );
      expect(replayed).toBe(false);
      timeline.push(states('created', created));
      expect(created.totals).toEqual(expectedTotals);
      expect(created.customerId).toBe(shop.customerId);
      expect(created.items[0]).toMatchObject({
        variantId: shop.variantId,
        quantity,
        unitPriceMinor: UNIT_PRICE_MINOR,
        taxBasisPoints: TAX_BASIS_POINTS,
      });
      expect(await stockLevel(shop.variantId)).toEqual({ onHand: OPENING_STOCK, reserved: 0 });

      const scope = scopeOf(created.id);
      timeline.push(states('confirmed', await confirmOrder(agentSide.client, scope)));
      expect(await stockLevel(shop.variantId)).toEqual({ onHand: OPENING_STOCK, reserved: 2 });

      const advance = Math.floor(expectedTotals.totalMinor / 2);
      const advanced = await recordOrderPayment(
        agentSide.client,
        scope,
        { amountMinor: advance, method: 'upi', reference: 'TEST-ONLY-journey-advance' },
        'journey-advance'
      );
      expect(advanced.replayed).toBe(false);
      expect(advanced.ledger).toMatchObject({
        paymentStatus: 'partially_paid',
        paidMinor: advance,
        remainingMinor: expectedTotals.totalMinor - advance,
      });
      timeline.push(states('advance-paid', await getOrderDetail(agentSide.client, scope)));

      timeline.push(states('processing', await processOrder(agentSide.client, scope)));
      const beforePack = await getOrderDetail(agentSide.client, scope);
      timeline.push(states('packed', await packOrder(agentSide.client, scope, beforePack.version)));

      // Cancelling a packed order is refused and writes nothing; stock stays reserved.
      const packedSnapshot = await snapshotWorld(db);
      await expectApiError(cancelOrder(agentSide.client, scope), 422);
      expect(await snapshotWorld(db)).toEqual(packedSnapshot);

      timeline.push(states('shipped', await shipOrder(agentSide.client, scope)));
      expect(await stockLevel(shop.variantId)).toEqual({ onHand: 8, reserved: 0 });
      timeline.push(states('delivered', await deliverOrder(agentSide.client, scope)));

      const remaining = expectedTotals.totalMinor - advance;
      await expectApiError(
        recordOrderPayment(
          agentSide.client,
          scope,
          { amountMinor: remaining + 1, method: 'upi' },
          'journey-overpay'
        ),
        422
      );
      const settled = await recordOrderPayment(
        agentSide.client,
        scope,
        { amountMinor: remaining, method: 'cash' },
        'journey-balance'
      );
      expect(settled.ledger).toMatchObject({ paymentStatus: 'paid', remainingMinor: 0 });
      timeline.push(states('paid', await getOrderDetail(agentSide.client, scope)));

      timeline.push(states('return-requested', await requestOrderReturn(agentSide.client, scope)));
      timeline.push(states('return-approved', await approveOrderReturn(agentSide.client, scope)));
      timeline.push(states('return-received', await receiveOrderReturn(agentSide.client, scope)));
      expect(await stockLevel(shop.variantId)).toEqual({ onHand: 8, reserved: 0 });
      const lineId = created.items[0]!.lineId;
      const restocked = await restockOrderReturn(agentSide.client, scope, [
        { orderItemId: lineId, quantity: 1 },
      ]);
      expect(restocked.restocked).toEqual([{ orderItemId: lineId, quantity: 1 }]);
      expect(await stockLevel(shop.variantId)).toEqual({ onHand: 9, reserved: 0 });
      timeline.push(states('return-closed', await closeOrderReturn(agentSide.client, scope)));

      const refundMinor = Math.floor(expectedTotals.totalMinor / 2);
      const refundBody = {
        amountMinor: refundMinor,
        method: 'upi' as const,
        reference: 'TEST-ONLY-journey-refund',
      };
      await expectApiError(
        recordOrderRefund(agentSide.client, scope, refundBody, 'journey-refund'),
        403,
        API_ERROR_CODES.FORBIDDEN
      );
      const refunded = await recordOrderRefund(admin.client, scope, refundBody, 'journey-refund');
      expect(refunded.replayed).toBe(false);
      expect(refunded.ledger).toMatchObject({
        refundedMinor: refundMinor,
        netMinor: expectedTotals.totalMinor - refundMinor,
      });
      timeline.push(states('refunded', await getOrderDetail(agentSide.client, scope)));

      expect(timeline).toEqual([
        'created|new|unpaid|unfulfilled|none',
        'confirmed|confirmed|unpaid|unfulfilled|none',
        'advance-paid|confirmed|partially_paid|unfulfilled|none',
        'processing|processing|partially_paid|unfulfilled|none',
        'packed|processing|partially_paid|packed|none',
        'shipped|shipped|partially_paid|shipped|none',
        'delivered|delivered|partially_paid|delivered|none',
        'paid|delivered|paid|delivered|none',
        'return-requested|delivered|paid|delivered|requested',
        'return-approved|delivered|paid|delivered|approved',
        'return-received|delivered|paid|delivered|received',
        'return-closed|delivered|paid|delivered|closed',
        'refunded|delivered|partially_paid|delivered|closed',
      ]);

      expect(await movements()).toEqual(['adjustment:10', 'deduct:2', 'reserve:2', 'restock:1']);
      const history = await getPaymentHistory(admin.client, scope, { limit: LIST_LIMIT });
      expect(history.items.map((item) => `${item.kind}:${item.amountMinor}`).sort()).toEqual(
        [`payment:${advance}`, `payment:${remaining}`, `refund:${refundMinor}`].sort()
      );
      expect(await db.select().from(orderPaymentEntries)).toHaveLength(3);

      // List, single read and search agree with the ledger; the stored line snapshot ignores later catalog changes.
      const listed = await listOrders(agentSide.client, seller.workspaceId, { limit: LIST_LIMIT });
      expect(listed.items).toEqual([
        expect.objectContaining({ id: created.id, status: 'delivered', returnStatus: 'closed' }),
      ]);
      const searched = await searchOrders(agentSide.client, seller.workspaceId, {
        search: 'Asha',
        limit: LIST_LIMIT,
      });
      expect(searched.items.map((item) => item.id)).toEqual([created.id]);
      await db
        .update(productVariants)
        .set({ salePriceMinor: UNIT_PRICE_MINOR * 2 })
        .where(eq(productVariants.id, shop.variantId));
      const reread = await getOrder(agentSide.client, seller.workspaceId, created.id);
      expect(reread.items[0]).toMatchObject({ unitPriceMinor: UNIT_PRICE_MINOR });
      expect(reread.totals).toEqual(expectedTotals);

      const stockHistory = await getStockHistory(admin.client, seller.workspaceId, {
        variantId: shop.variantId,
      });
      expect(stockHistory.items.map((item) => item.kind).sort()).toEqual([
        'adjustment',
        'deduct',
        'reserve',
        'restock',
      ]);
      expect(stockHistory.items.reduce((sum, item) => sum + item.onHandDelta, 0)).toBe(9);
    });

    it('cancels only after unpack, releases the reservation once, keeps the advance in the ledger and refunds it separately', async () => {
      const { admin, agentSide } = setup();
      const shop = await seedShop(admin);
      const confirmed = await createConfirmedOrder(agentSide, shop, 3);
      const scope = scopeOf(confirmed.id);
      expect(await stockLevel(shop.variantId)).toEqual({ onHand: OPENING_STOCK, reserved: 3 });

      const advance = 100000;
      await recordOrderPayment(
        agentSide.client,
        scope,
        { amountMinor: advance, method: 'upi' },
        'cancel-advance'
      );
      await processOrder(agentSide.client, scope);
      const detail = await getOrderDetail(agentSide.client, scope);
      const packed = await packOrder(agentSide.client, scope, detail.version);
      expect(packed.fulfilmentStatus).toBe('packed');

      const packedSnapshot = await snapshotWorld(db);
      await expectApiError(cancelOrder(agentSide.client, scope), 422);
      expect(await snapshotWorld(db)).toEqual(packedSnapshot);

      const unpacked = await unpackOrder(agentSide.client, scope, packed.version);
      expect(unpacked.fulfilmentStatus).not.toBe('packed');
      const cancelled = await cancelOrder(agentSide.client, scope);
      expect(cancelled).toMatchObject({ status: 'cancelled', paymentStatus: 'partially_paid' });
      expect(await stockLevel(shop.variantId)).toEqual({ onHand: OPENING_STOCK, reserved: 0 });
      expect(await movements()).toEqual(['adjustment:10', 'release:3', 'reserve:3']);

      // A second cancel is a replay: same answer, nothing written.
      const settled = await snapshotWorld(db);
      expect(await cancelOrder(agentSide.client, scope)).toEqual(cancelled);
      expect(await snapshotWorld(db)).toEqual(settled);

      const terminal = await getOrderDetail(agentSide.client, scope);
      expect(terminal.payment).toMatchObject({
        paidMinor: advance,
        refundedMinor: 0,
        remainingMinor: 0,
      });
      await expectApiError(
        recordOrderPayment(
          agentSide.client,
          scope,
          { amountMinor: 1000, method: 'upi' },
          'cancel-late'
        ),
        422
      );
      const refundBody = { amountMinor: advance, method: 'upi' as const };
      await expectApiError(
        recordOrderRefund(agentSide.client, scope, refundBody, 'cancel-refund'),
        403
      );
      const refund = await recordOrderRefund(admin.client, scope, refundBody, 'cancel-refund');
      expect(refund.ledger.paymentStatus).toBe('refunded');
      expect(await movements()).toEqual(['adjustment:10', 'release:3', 'reserve:3']);
    });

    it('records a shipped parcel returning to origin and a rejected return without moving stock or the order status', async () => {
      const { admin, agentSide } = setup();
      const shop = await seedShop(admin);

      const rto = await createConfirmedOrder(agentSide, shop, 1);
      const rtoScope = scopeOf(rto.id);
      await processOrder(agentSide.client, rtoScope);
      const rtoDetail = await getOrderDetail(agentSide.client, rtoScope);
      await packOrder(agentSide.client, rtoScope, rtoDetail.version);
      const shipped = await shipOrder(agentSide.client, rtoScope);
      const returned = await returnOrderToOrigin(agentSide.client, rtoScope);
      // Return to origin moves the parcel, not the order status, and the read model agrees with the response.
      expect(returned.fulfilmentStatus).toBe('rto');
      expect(returned.status).toBe(shipped.status);
      const persisted = await getOrderDetail(agentSide.client, rtoScope);
      expect(persisted).toMatchObject({
        fulfilmentStatus: 'rto',
        status: shipped.status,
      });

      const delivered = await createConfirmedOrder(agentSide, shop, 1);
      const deliveredScope = scopeOf(delivered.id);
      await processOrder(agentSide.client, deliveredScope);
      const deliveredDetail = await getOrderDetail(agentSide.client, deliveredScope);
      await packOrder(agentSide.client, deliveredScope, deliveredDetail.version);
      await shipOrder(agentSide.client, deliveredScope);
      await deliverOrder(agentSide.client, deliveredScope);
      await requestOrderReturn(agentSide.client, deliveredScope);
      const rejected = await rejectOrderReturn(agentSide.client, deliveredScope);
      expect(rejected.returnStatus).toBe('rejected');
      expect(rejected.status).toBe('delivered');
      expect(await stockLevel(shop.variantId)).toEqual({ onHand: OPENING_STOCK - 2, reserved: 0 });
    });
  });

  describe('idempotency, concurrency and optimistic versions', () => {
    it('replays a product create and a stock adjustment by key, and refuses a changed body or a taken SKU', async () => {
      const { admin } = setup();
      const input = productInput('KUR-IDEM-1');
      const first = await createProduct(admin.client, seller.workspaceId, input, {
        idempotencyKey: 'dup-product',
      });
      expect(first.replayed).toBe(false);
      const replay = await createProduct(admin.client, seller.workspaceId, input, {
        idempotencyKey: 'dup-product',
      });
      expect(replay.replayed).toBe(true);
      expect(replay.product.id).toBe(first.product.id);
      expect(await db.select().from(products)).toHaveLength(1);

      const changed = { ...input, name: 'TEST-ONLY Another name' };
      expect(
        isIdempotencyConflictError(
          await expectApiError(
            createProduct(admin.client, seller.workspaceId, changed, {
              idempotencyKey: 'dup-product',
            }),
            409
          )
        )
      ).toBe(true);
      expect(
        isSkuConflictError(
          await expectApiError(
            createProduct(admin.client, seller.workspaceId, productInput('KUR-IDEM-1'), {
              idempotencyKey: createIdempotencyKey(),
            }),
            409
          )
        )
      ).toBe(true);
      expect(await db.select().from(products)).toHaveLength(1);

      const variantId = first.product.variants[0]!.id;
      const scope = { workspaceId: seller.workspaceId, variantId };
      const adjustment = { quantity: 6, reason: 'Opening stock count' };
      const adjusted = await adjustStock(admin.client, scope, adjustment, {
        idempotencyKey: 'dup-stock',
      });
      const adjustedAgain = await adjustStock(admin.client, scope, adjustment, {
        idempotencyKey: 'dup-stock',
      });
      expect([adjusted.replayed, adjustedAgain.replayed]).toEqual([false, true]);
      expect(adjustedAgain.adjustment).toEqual(adjusted.adjustment);
      expect(await stockLevel(variantId)).toEqual({ onHand: 6, reserved: 0 });
      await expectApiError(
        adjustStock(
          admin.client,
          scope,
          { ...adjustment, quantity: 7 },
          { idempotencyKey: 'dup-stock' }
        ),
        409,
        API_ERROR_CODES.IDEMPOTENCY_CONFLICT
      );
      expect(await stockLevel(variantId)).toEqual({ onHand: 6, reserved: 0 });
      expect(await movements()).toEqual(['adjustment:6']);
    });

    it('replays an order create by key, refuses a changed body, sends nothing for an invalid key, and creates one order from five parallel creates', async () => {
      const { admin, agentSide } = setup();
      const shop = await seedShop(admin);

      const first = await placeOrder(agentSide, shop, 2, 'dup-create');
      const replay = await placeOrder(agentSide, shop, 2, 'dup-create');
      expect([first.replayed, replay.replayed]).toEqual([false, true]);
      expect(replay.order).toEqual(first.order);
      await expectApiError(
        placeOrder(agentSide, shop, 3, 'dup-create'),
        409,
        API_ERROR_CODES.IDEMPOTENCY_CONFLICT
      );

      // The wrapper refuses a key the server would refuse before any request leaves the client.
      const sentBefore = agentSide.requests.length;
      await expect(placeOrder(agentSide, shop, 1, 'has space')).rejects.toThrow(
        'A valid order idempotency key is required.'
      );
      expect(agentSide.requests).toHaveLength(sentBefore);
      expect(await db.select().from(orders)).toHaveLength(1);

      const outcomes = await Promise.all(
        Array.from({ length: 5 }, () => placeOrder(agentSide, shop, 2, 'dup-parallel-create'))
      );
      expect(outcomes.filter((outcome) => !outcome.replayed)).toHaveLength(1);
      expect(new Set(outcomes.map((outcome) => outcome.order.id)).size).toBe(1);
      expect(await db.select().from(orders)).toHaveLength(2);
      expect(await stockLevel(shop.variantId)).toEqual({ onHand: OPENING_STOCK, reserved: 0 });
    });

    it('reserves stock once for five parallel confirms and records one payment for a repeated key without ever overpaying', async () => {
      const { admin, agentSide } = setup();
      const shop = await seedShop(admin);
      const { order } = await placeOrder(agentSide, shop, 4);
      const scope = scopeOf(order.id);

      const confirms = await Promise.all(
        Array.from({ length: 5 }, () => confirmOrder(agentSide.client, scope))
      );
      expect(confirms.every((confirmed) => confirmed.status === 'confirmed')).toBe(true);
      expect(await stockLevel(shop.variantId)).toEqual({ onHand: OPENING_STOCK, reserved: 4 });
      expect(await movements()).toEqual(['adjustment:10', 'reserve:4']);

      const total = order.totals.totalMinor;
      const body = { amountMinor: 1000, method: 'upi' as const };
      const parallel = await Promise.all(
        Array.from({ length: 5 }, () =>
          recordOrderPayment(agentSide.client, scope, body, 'dup-pay')
        )
      );
      expect(parallel.filter((entry) => !entry.replayed)).toHaveLength(1);
      expect(await db.select().from(orderPaymentEntries)).toHaveLength(1);
      await expectApiError(
        recordOrderPayment(agentSide.client, scope, { ...body, amountMinor: 2000 }, 'dup-pay'),
        409,
        API_ERROR_CODES.IDEMPOTENCY_CONFLICT
      );

      // Two different keys each trying to pay the whole remaining amount: exactly one can win.
      const remaining = total - 1000;
      const race = await Promise.allSettled([
        recordOrderPayment(
          agentSide.client,
          scope,
          { amountMinor: remaining, method: 'upi' },
          'race-a'
        ),
        recordOrderPayment(
          agentSide.client,
          scope,
          { amountMinor: remaining, method: 'upi' },
          'race-b'
        ),
      ]);
      expect(race.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const losers = race.filter(
        (result): result is PromiseRejectedResult => result.status === 'rejected'
      );
      expect(losers).toHaveLength(1);
      expect(losers[0]!.reason).toMatchObject({ status: 422 });
      const [row] = await db.select().from(orders).where(eq(orders.id, order.id));
      expect(row!.paymentStatus).toBe('paid');
      expect(await db.select().from(orderPaymentEntries)).toHaveLength(2);
    });

    it('refuses a stale pack version with 409, replays a current-version pack without a second write, and restocks a returned line once', async () => {
      const { admin, agentSide } = setup();
      const shop = await seedShop(admin);
      const order = await createConfirmedOrder(agentSide, shop, 3);
      const scope = scopeOf(order.id);
      const processed = await processOrder(agentSide.client, scope);
      expect(processed.version).toBeGreaterThan(order.version);

      await expectApiError(
        packOrder(agentSide.client, scope, order.version),
        409,
        API_ERROR_CODES.ORDER_VERSION_CONFLICT
      );
      expect((await getOrderDetail(agentSide.client, scope)).fulfilmentStatus).not.toBe('packed');
      const packed = await packOrder(agentSide.client, scope, processed.version);
      const packedSnapshot = await snapshotWorld(db);
      expect(await packOrder(agentSide.client, scope, processed.version)).toEqual(packed);
      expect(await snapshotWorld(db)).toEqual(packedSnapshot);

      await shipOrder(agentSide.client, scope);
      await deliverOrder(agentSide.client, scope);
      await requestOrderReturn(agentSide.client, scope);
      await approveOrderReturn(agentSide.client, scope);
      const lineId = order.items[0]!.lineId;

      // Restock before the goods are received is refused and writes nothing.
      await expectApiError(
        restockOrderReturn(agentSide.client, scope, [{ orderItemId: lineId, quantity: 1 }]),
        422
      );
      expect(await movements()).toEqual(['adjustment:10', 'deduct:3', 'reserve:3']);

      await receiveOrderReturn(agentSide.client, scope);
      const first = await restockOrderReturn(agentSide.client, scope, [
        { orderItemId: lineId, quantity: 2 },
      ]);
      expect(first.restocked).toEqual([{ orderItemId: lineId, quantity: 2 }]);
      expect(await stockLevel(shop.variantId)).toEqual({
        onHand: OPENING_STOCK - 3 + 2,
        reserved: 0,
      });

      const settled = await snapshotWorld(db);
      await restockOrderReturn(agentSide.client, scope, [{ orderItemId: lineId, quantity: 2 }]);
      expect(await snapshotWorld(db)).toEqual(settled);
      await expectApiError(
        restockOrderReturn(agentSide.client, scope, [{ orderItemId: lineId, quantity: 1 }]),
        409,
        API_ERROR_CODES.IDEMPOTENCY_CONFLICT
      );
      await expectApiError(
        restockOrderReturn(agentSide.client, scope, [{ orderItemId: lineId, quantity: 4 }]),
        422,
        API_ERROR_CODES.VALIDATION_FAILED
      );
      expect(await snapshotWorld(db)).toEqual(settled);
      expect(await movements()).toEqual(['adjustment:10', 'deduct:3', 'reserve:3', 'restock:2']);
    });
  });

  describe('independent write gates', () => {
    it('manual-create-closed: with only the shared order-write gate on, manual create answers 503 with zero writes while the order lifecycle stays open', async () => {
      const open = setup();
      const shop = await seedShop(open.admin);
      const { order: existing } = await placeOrder(open.admin, shop, 1, 'manual-gate-existing');
      const { admin } = setup({ orders: true, manual: false, catalog: false, stock: false });

      expect(await getWorkspaceWriteCapabilities(admin.client, seller.workspaceId)).toMatchObject({
        canCreateOrder: false,
      });
      const before = await snapshotWorld(db);
      await expectApiError(
        placeOrder(admin, shop, 1, 'manual-gate-closed'),
        503,
        API_ERROR_CODES.SERVICE_UNAVAILABLE
      );
      expect(await snapshotWorld(db)).toEqual(before);

      // The other order writes are not touched by the manual gate.
      expect((await confirmOrder(admin.client, scopeOf(existing.id))).status).toBe('confirmed');
    });

    it('product-only: creates a product through the wrapper but refuses stock adjustment with 503 and zero writes, and the capability says so', async () => {
      const { admin } = setup({ orders: false, catalog: true, stock: false });
      const created = await createProduct(admin.client, seller.workspaceId, productInput(), {
        idempotencyKey: createIdempotencyKey(),
      });
      expect(created.replayed).toBe(false);
      const variantId = created.product.variants[0]!.id;
      expect(await stockLevel(variantId)).toEqual({ onHand: 0, reserved: 0 });

      const caps = await getWorkspaceWriteCapabilities(admin.client, seller.workspaceId);
      expect(caps).toMatchObject({ canCreateProduct: true, canAdjustStock: false });

      const before = await snapshotWorld(db);
      const refused = await expectApiError(
        adjustStock(
          admin.client,
          { workspaceId: seller.workspaceId, variantId },
          { quantity: OPENING_STOCK, reason: 'Opening stock count' },
          { idempotencyKey: createIdempotencyKey() }
        ),
        503,
        API_ERROR_CODES.SERVICE_UNAVAILABLE
      );
      expect(refused.message).toBeTruthy();
      expect(await snapshotWorld(db)).toEqual(before);
      expect(await stockLevel(variantId)).toEqual({ onHand: 0, reserved: 0 });
      expect(await movements()).toEqual([]);
      expect((await getStockHistory(admin.client, seller.workspaceId)).items).toEqual([]);
    });

    it('stock-only: adjusts stock through the wrapper but refuses product create with 503 and zero writes, and the capability says so', async () => {
      const open = setup();
      const shop = await seedShop(open.admin);
      const { admin, agentSide } = setup({ orders: false, catalog: false, stock: true });

      const caps = await getWorkspaceWriteCapabilities(admin.client, seller.workspaceId);
      expect(caps).toMatchObject({ canCreateProduct: false, canAdjustStock: true });

      const before = await snapshotWorld(db);
      await expectApiError(
        createProduct(admin.client, seller.workspaceId, productInput(), {
          idempotencyKey: createIdempotencyKey(),
        }),
        503,
        API_ERROR_CODES.SERVICE_UNAVAILABLE
      );
      expect(await snapshotWorld(db)).toEqual(before);
      expect(await db.select().from(products)).toHaveLength(1);

      // The gate is not enough on its own: the agent role still lacks products.write.
      await expectApiError(
        adjustStock(
          agentSide.client,
          { workspaceId: seller.workspaceId, variantId: shop.variantId },
          { quantity: 5, reason: 'Found stock' },
          { idempotencyKey: createIdempotencyKey() }
        ),
        403,
        API_ERROR_CODES.FORBIDDEN
      );
      expect(await snapshotWorld(db)).toEqual(before);

      const scope = { workspaceId: seller.workspaceId, variantId: shop.variantId };
      const adjusted = await adjustStock(
        admin.client,
        scope,
        { quantity: 5, reason: 'Found stock' },
        { idempotencyKey: 'stock-only-adjust' }
      );
      expect(adjusted.replayed).toBe(false);
      expect(await stockLevel(shop.variantId)).toEqual({ onHand: OPENING_STOCK + 5, reserved: 0 });
      expect(await movements()).toEqual(['adjustment:10', 'adjustment:5']);
      const replay = await adjustStock(
        admin.client,
        scope,
        { quantity: 5, reason: 'Found stock' },
        { idempotencyKey: 'stock-only-adjust' }
      );
      expect(replay.replayed).toBe(true);
      expect(await movements()).toEqual(['adjustment:10', 'adjustment:5']);

      // Orders stay off in this configuration: the order gate is independent of both.
      await expectApiError(placeOrder(admin, shop, 1), 503);
    });

    it('orders-only: creates an order but neither product create nor stock adjustment, each refused with 503 and zero writes', async () => {
      const open = setup();
      const shop = await seedShop(open.admin);
      // This fixture supports a successful manual create, so it opens the separate manual gate explicitly.
      const { admin, agentSide } = setup({
        orders: true,
        manual: true,
        catalog: false,
        stock: false,
      });
      const before = await snapshotWorld(db);

      await expectApiError(
        createProduct(admin.client, seller.workspaceId, productInput(), {
          idempotencyKey: createIdempotencyKey(),
        }),
        503
      );
      await expectApiError(
        adjustStock(
          admin.client,
          { workspaceId: seller.workspaceId, variantId: shop.variantId },
          { quantity: 5, reason: 'Found stock' },
          { idempotencyKey: createIdempotencyKey() }
        ),
        503
      );
      expect(await snapshotWorld(db)).toEqual(before);

      const { order, replayed } = await placeOrder(agentSide, shop, 1);
      expect(replayed).toBe(false);
      expect((await confirmOrder(agentSide.client, scopeOf(order.id))).status).toBe('confirmed');
      expect(await stockLevel(shop.variantId)).toEqual({ onHand: OPENING_STOCK, reserved: 1 });
    });
  });

  describe('transport, authentication, authorization and tenancy', () => {
    it('sends the stand-in session cookie without browser credentials, the order contract only on order paths, and the idempotency key as a header', async () => {
      const { admin } = setup();
      const shop = await seedShop(admin);
      const { order } = await placeOrder(admin, shop, 1, 'transport-create');
      await getOrderDetail(admin.client, scopeOf(order.id));
      await listCatalogProducts(admin.client, seller.workspaceId);

      for (const request of admin.requests) {
        expect(request.cookie).toBe(`${HARNESS_SESSION_COOKIE}=${seller.userId}`);
        expect(request.credentials).toBe('omit');
      }
      const orderRequests = admin.requests.filter((request) => request.path.includes('/orders'));
      expect(orderRequests).toHaveLength(2);
      for (const request of orderRequests) {
        expect(request.accept).toBe(ORDER_CONTRACT_ACCEPT_VALUE);
      }
      const productRequest = admin.requests.find((request) => request.path.endsWith('/products'));
      expect(productRequest?.accept).not.toBe(ORDER_CONTRACT_ACCEPT_VALUE);
      const create = admin.requests.find(
        (request) => request.method === 'POST' && request.path.endsWith('/orders')
      );
      expect(create?.idempotencyKey).toBe('transport-create');
    });

    it('answers every wrapper call without a session with ApiError 401, notifies the session hook, and writes nothing', async () => {
      const { admin, agentSide, anonymous } = setup();
      const shop = await seedShop(admin);
      const order = await createConfirmedOrder(agentSide, shop, 1);
      const scope = scopeOf(order.id);
      const before = await snapshotWorld(db);
      const client: ApiClient = anonymous.client;
      const ws = seller.workspaceId;
      const key = createIdempotencyKey();
      const calls: [string, () => Promise<unknown>][] = [
        ['listWorkspaces', () => listWorkspaces(client)],
        ['capabilities', () => getWorkspaceWriteCapabilities(client, ws)],
        ['listCatalogProducts', () => listCatalogProducts(client, ws)],
        ['listCatalogVariants', () => listCatalogVariants(client, ws)],
        ['searchOrderCustomers', () => searchOrderCustomers(client, ws, { search: 'Asha' })],
        ['listCustomerDirectory', () => listCustomerDirectory(client, ws, {})],
        [
          'getCustomerDirectoryDetail',
          () => getCustomerDirectoryDetail(client, ws, shop.customerId),
        ],
        ['listOrders', () => listOrders(client, ws, { limit: LIST_LIMIT })],
        ['getOrderDetail', () => getOrderDetail(client, scope)],
        ['getPaymentHistory', () => getPaymentHistory(client, scope, { limit: LIST_LIMIT })],
        ['getStockHistory', () => getStockHistory(client, ws)],
        ['createProduct', () => createProduct(client, ws, productInput(), { idempotencyKey: key })],
        [
          'adjustStock',
          () =>
            adjustStock(
              client,
              { workspaceId: ws, variantId: shop.variantId },
              { quantity: 1, reason: 'Found stock' },
              { idempotencyKey: key }
            ),
        ],
        ['createOrder', () => placeOrder(anonymous, shop, 1, key)],
        ['confirmOrder', () => confirmOrder(client, scope)],
        ['processOrder', () => processOrder(client, scope)],
        ['cancelOrder', () => cancelOrder(client, scope)],
        ['shipOrder', () => shipOrder(client, scope)],
        [
          'recordOrderPayment',
          () => recordOrderPayment(client, scope, { amountMinor: 1, method: 'upi' }, key),
        ],
        [
          'recordOrderRefund',
          () => recordOrderRefund(client, scope, { amountMinor: 1, method: 'upi' }, key),
        ],
      ];
      for (const [label, call] of calls) {
        const error = await call().then(
          () => null,
          (thrown: unknown) => thrown
        );
        expect([label, error instanceof ApiError && error.status]).toEqual([label, 401]);
      }
      expect(anonymous.unauthorizedCalls()).toBe(calls.length);
      expect(await snapshotWorld(db)).toEqual(before);
    });

    it('answers a member of another workspace with ApiError 404 on every wrapper, leaking neither ids nor customer data, and writes nothing', async () => {
      const { admin, agentSide, rivalSide } = setup();
      const shop = await seedShop(admin);
      const order = await createConfirmedOrder(agentSide, shop, 1);
      const before = await snapshotWorld(db);
      const client = rivalSide.client;
      const ws = seller.workspaceId;
      const scope = scopeOf(order.id);
      const key = createIdempotencyKey();
      const calls: [string, () => Promise<unknown>][] = [
        ['capabilities', () => getWorkspaceWriteCapabilities(client, ws)],
        ['listCatalogProducts', () => listCatalogProducts(client, ws)],
        [
          'listCatalogVariants',
          () => listCatalogVariants(client, ws, { productId: shop.productId }),
        ],
        ['searchOrderCustomers', () => searchOrderCustomers(client, ws, { search: 'Asha' })],
        ['listCustomerDirectory', () => listCustomerDirectory(client, ws, { search: 'Asha' })],
        [
          'getCustomerDirectoryDetail',
          () => getCustomerDirectoryDetail(client, ws, shop.customerId),
        ],
        ['listOrders', () => listOrders(client, ws, { limit: LIST_LIMIT })],
        ['searchOrders', () => searchOrders(client, ws, { search: 'Asha', limit: LIST_LIMIT })],
        ['getOrder', () => getOrder(client, ws, order.id)],
        ['getOrderDetail', () => getOrderDetail(client, scope)],
        ['getPaymentHistory', () => getPaymentHistory(client, scope, { limit: LIST_LIMIT })],
        ['getStockHistory', () => getStockHistory(client, ws)],
        ['createProduct', () => createProduct(client, ws, productInput(), { idempotencyKey: key })],
        [
          'adjustStock',
          () =>
            adjustStock(
              client,
              { workspaceId: ws, variantId: shop.variantId },
              { quantity: 5, reason: 'Found stock' },
              { idempotencyKey: key }
            ),
        ],
        ['createOrder', () => placeOrder(rivalSide, shop, 1, key)],
        ['confirmOrder', () => confirmOrder(client, scope)],
        ['processOrder', () => processOrder(client, scope)],
        ['cancelOrder', () => cancelOrder(client, scope)],
        [
          'recordOrderPayment',
          () => recordOrderPayment(client, scope, { amountMinor: 1, method: 'upi' }, key),
        ],
        [
          'recordOrderRefund',
          () => recordOrderRefund(client, scope, { amountMinor: 1, method: 'upi' }, key),
        ],
      ];
      for (const [label, call] of calls) {
        const error = await call().then(
          () => null,
          (thrown: unknown) => thrown
        );
        expect([label, error instanceof ApiError && error.status]).toEqual([label, 404]);
        const serialised = JSON.stringify({
          message: (error as ApiError).message,
          ...(error as object),
        });
        expect(serialised).not.toContain(CUSTOMER_NAME);
        expect(serialised).not.toContain(order.id);
      }
      expect(await snapshotWorld(db)).toEqual(before);
    });

    it('treats another workspace’s order, customer and variant ids as nonexistent from inside a workspace of its own', async () => {
      const { admin, agentSide, rivalSide } = setup();
      const shop = await seedShop(admin);
      const order = await createConfirmedOrder(agentSide, shop, 1);
      const before = await snapshotWorld(db);
      const rivalWs = rival.workspaceId;
      const rivalScope = scopeOf(order.id, rivalWs);
      const rivalCustomer = await seedCustomer(rivalWs, {
        displayName: 'TEST-ONLY Rival Customer',
        phoneE164: '+12025550177',
      });
      const afterRivalSeed = await snapshotWorld(db);

      await expectApiError(getOrderDetail(rivalSide.client, rivalScope), 404);
      await expectApiError(confirmOrder(rivalSide.client, rivalScope), 404);
      await expectApiError(cancelOrder(rivalSide.client, rivalScope), 404);
      await expectApiError(
        recordOrderPayment(
          rivalSide.client,
          rivalScope,
          { amountMinor: 1000, method: 'upi' },
          'rival-pay'
        ),
        404
      );
      await expectApiError(
        getPaymentHistory(rivalSide.client, rivalScope, { limit: LIST_LIMIT }),
        404
      );
      await expectApiError(
        getCustomerDirectoryDetail(rivalSide.client, rivalWs, shop.customerId),
        404
      );
      expect((await listOrders(rivalSide.client, rivalWs, { limit: LIST_LIMIT })).items).toEqual(
        []
      );

      const own = await searchOrderCustomers(rivalSide.client, rivalWs, { search: 'Rival' });
      expect(own.items.map((item) => item.customerId)).toEqual([rivalCustomer]);
      expect(
        (await searchOrderCustomers(rivalSide.client, rivalWs, { search: 'Asha' })).items
      ).toEqual([]);

      // Using our customer or variant inside their workspace creates nothing.
      const crossCustomer = await expectApiError(
        createOrder(
          rivalSide.client,
          rivalWs,
          {
            customerId: shop.customerId,
            lines: [{ variantId: shop.variantId, quantity: 1, discountMinor: 0 }],
            shippingMinor: 0,
            shippingAddress: SHIPPING_ADDRESS,
          },
          { idempotencyKey: 'rival-cross-customer' }
        ),
        422
      );
      expect(crossCustomer.code).toBe(API_ERROR_CODES.VALIDATION_FAILED);
      const crossVariant = await expectApiError(
        createOrder(
          rivalSide.client,
          rivalWs,
          {
            customerId: rivalCustomer,
            lines: [{ variantId: shop.variantId, quantity: 1, discountMinor: 0 }],
            shippingMinor: 0,
            shippingAddress: SHIPPING_ADDRESS,
          },
          { idempotencyKey: 'rival-cross-variant' }
        ),
        422
      );
      expect(crossVariant.code).toBe(API_ERROR_CODES.VALIDATION_FAILED);
      expect(await snapshotWorld(db)).toEqual(afterRivalSeed);
      expect(afterRivalSeed).toEqual(before);
    });

    it('lets the agent role create, confirm and take payments but not refund, edit the catalog or adjust stock', async () => {
      const { admin, agentSide } = setup();
      const shop = await seedShop(admin);
      const order = await createConfirmedOrder(agentSide, shop, 1);
      const scope = scopeOf(order.id);
      const paid = await recordOrderPayment(
        agentSide.client,
        scope,
        { amountMinor: 1000, method: 'upi' },
        'role-pay'
      );
      expect(paid.replayed).toBe(false);
      const before = await snapshotWorld(db);

      await expectApiError(
        recordOrderRefund(
          agentSide.client,
          scope,
          { amountMinor: 500, method: 'upi' },
          'role-refund'
        ),
        403,
        API_ERROR_CODES.FORBIDDEN
      );
      await expectApiError(
        createProduct(agentSide.client, seller.workspaceId, productInput(), {
          idempotencyKey: createIdempotencyKey(),
        }),
        403,
        API_ERROR_CODES.FORBIDDEN
      );
      await expectApiError(
        adjustStock(
          agentSide.client,
          { workspaceId: seller.workspaceId, variantId: shop.variantId },
          { quantity: 5, reason: 'Found stock' },
          { idempotencyKey: createIdempotencyKey() }
        ),
        403,
        API_ERROR_CODES.FORBIDDEN
      );
      expect(await snapshotWorld(db)).toEqual(before);
      expect(await stockLevel(shop.variantId)).toEqual({ onHand: OPENING_STOCK, reserved: 1 });
    });

    it('stops a removed member at the workspace boundary on reads and writes, and keeps the reservation', async () => {
      const { admin, agentSide } = setup();
      const shop = await seedShop(admin);
      const order = await createConfirmedOrder(agentSide, shop, 2);
      const scope = scopeOf(order.id);
      await db
        .update(workspaceMembers)
        .set({ removedAt: new Date() })
        .where(eq(workspaceMembers.id, agent.memberId));
      const before = await snapshotWorld(db);

      await expectApiError(getOrderDetail(agentSide.client, scope), 404);
      await expectApiError(cancelOrder(agentSide.client, scope), 404);
      await expectApiError(
        recordOrderPayment(
          agentSide.client,
          scope,
          { amountMinor: 1000, method: 'upi' },
          'removed-pay'
        ),
        404
      );
      expect(await snapshotWorld(db)).toEqual(before);
      expect(await stockLevel(shop.variantId)).toEqual({ onHand: OPENING_STOCK, reserved: 2 });
    });

    it('answers every gated write wrapper with ApiError 503 while the gates are off, and still serves reads', async () => {
      const open = setup();
      const shop = await seedShop(open.admin);
      const order = await createConfirmedOrder(open.agentSide, shop, 1);
      const before = await snapshotWorld(db);
      const closed = createClientHarness(db, ALL_GATES_CLOSED);
      const closedAdmin = closed.clientFor(seller);
      const closedAgent = closed.clientFor(agent);
      const scope = scopeOf(order.id);
      const key = createIdempotencyKey();

      await expectApiError(placeOrder(closedAgent, shop, 1, key), 503);
      await expectApiError(confirmOrder(closedAgent.client, scope), 503);
      await expectApiError(cancelOrder(closedAgent.client, scope), 503);
      await expectApiError(processOrder(closedAgent.client, scope), 503);
      await expectApiError(requestOrderReturn(closedAgent.client, scope), 503);
      await expectApiError(
        recordOrderPayment(closedAgent.client, scope, { amountMinor: 1, method: 'upi' }, key),
        503
      );
      await expectApiError(
        recordOrderRefund(closedAdmin.client, scope, { amountMinor: 1, method: 'upi' }, key),
        503
      );
      await expectApiError(
        searchOrderCustomers(closedAgent.client, seller.workspaceId, { search: 'Asha' }),
        503
      );
      await expectApiError(
        createProduct(closedAdmin.client, seller.workspaceId, productInput(), {
          idempotencyKey: key,
        }),
        503
      );
      await expectApiError(
        adjustStock(
          closedAdmin.client,
          { workspaceId: seller.workspaceId, variantId: shop.variantId },
          { quantity: 1, reason: 'Found stock' },
          { idempotencyKey: key }
        ),
        503
      );

      expect((await getOrderDetail(closedAgent.client, scope)).id).toBe(order.id);
      expect(
        (await listOrders(closedAgent.client, seller.workspaceId, { limit: LIST_LIMIT })).items
      ).toHaveLength(1);
      expect(
        (await getPaymentHistory(closedAgent.client, scope, { limit: LIST_LIMIT })).items
      ).toEqual([]);
      expect(await snapshotWorld(db)).toEqual(before);
    });

    it('answers a malformed order id with the same 404 as a missing one, so ids reveal nothing', async () => {
      const { admin, agentSide } = setup();
      await seedShop(admin);
      const missing = await expectApiError(
        getOrderDetail(agentSide.client, scopeOf(randomUUID())),
        404
      );
      const malformed = await expectApiError(
        getOrderDetail(agentSide.client, scopeOf('not-a-uuid')),
        404
      );
      expect([malformed.code, malformed.message]).toEqual([missing.code, missing.message]);
      await expectApiError(confirmOrder(agentSide.client, scopeOf('not-a-uuid')), 404);
    });

    it('keeps an erased customer out of the picker', async () => {
      const { admin, agentSide } = setup();
      await seedProduct(admin);
      await seedCustomer(seller.workspaceId, {
        displayName: 'TEST-ONLY Erased Person',
        phoneE164: '+12025550188',
        erasedAt: new Date(),
      });
      const picked = await searchOrderCustomers(agentSide.client, seller.workspaceId, {
        search: 'Erased',
      });
      expect(picked.items).toEqual([]);
    });
  });
});
