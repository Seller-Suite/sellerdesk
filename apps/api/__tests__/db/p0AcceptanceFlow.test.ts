import { fixturePaymentHistoryActor } from '../utils/paymentHistoryActorFixture';
import { randomUUID } from 'node:crypto';

import {
  API_ERROR_CODES,
  ORDER_CONTRACT_ACCEPT_VALUE,
  WorkspaceRole,
  calculateOrderTotals,
  customerPickerResponseSchema,
  derivePaymentStatus,
  listOrdersResponseSchema,
  orderDetailResponseSchema,
  orderStepResponseSchema,
  paymentHistoryResponseSchema,
  recordLedgerEntryResponseSchema,
  restockReturnResponseSchema,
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
import { hc } from 'hono/client';
import { z } from 'zod';

import { createApp } from '../../src/app';
import { createOrderCustomerRoutes } from '../../src/modules/orderCustomers/routes';
import { searchOrderCustomers } from '../../src/modules/orderCustomers/searchCustomers';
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
import { readPaymentHistory } from '../../src/modules/orderPayments/readPaymentHistory';
import { recordLedgerEntry } from '../../src/modules/orderPayments/recordLedgerEntry';
import { createOrderPaymentRoutes } from '../../src/modules/orderPayments/routes';
import { adjustStock } from '../../src/modules/productManagement/adjustStock';
import { createProduct } from '../../src/modules/productManagement/createProduct';
import { catalogWritePolicy } from '../../src/modules/productManagement/policy';
import { createProductRoutes } from '../../src/modules/products/routes';
import { createWorkspacesDependencies } from '../../src/modules/workspaces/utils';
import type { AppType } from '../../src/types';
import { addCatalogMember, catalogTenant, type CatalogActor } from '../utils/productFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

// All data below is synthetic: example.test addresses, +1202555 numbers and TEST-ONLY names.
const BASE_URL = 'http://acceptance.test';
const UNIT_PRICE_MINOR = 129900;
const TAX_BASIS_POINTS = 500;
const OPENING_STOCK = 10;
const CUSTOMER_NAME = 'TEST-ONLY Asha Acceptance';
const CUSTOMER_PHONE = '+12025550142';
const SHIPPING_ADDRESS = {
  recipientName: 'TEST-ONLY Recipient',
  phone: '+12025550100',
  line1: 'TEST-ONLY Address Line',
  city: 'TEST-ONLY City',
  state: 'TEST-ONLY State',
  postalCode: '999999',
  country: 'IN',
};
const FORBIDDEN_KEY_PATTERN = /workspace|idempotency|requestHash|purchase|cost|createdBy|actor/i;

/** The bare shape of a successful product create answer: the product and its variant ids. */
const createdProductSchema = z.object({
  product: z.object({ id: z.uuid(), variants: z.array(z.object({ id: z.uuid() })).min(1) }),
});

type Gates = { orders: boolean; catalog: boolean };
type SeedProductResult = { productId: string; variantId: string };
type ResponseLike = { status: number; json(): Promise<unknown> };

describe('P0 acceptance flow: synthetic customer to delivered, returned and cancelled orders (real Postgres, real routes, typed RPC)', () => {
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

  /** Composes the production wiring: real services, the real database-backed membership lookup, and a header-driven stand-in for the Better Auth session only. */
  function composeApp(gates: Gates = { orders: true, catalog: true }) {
    const dependencies = createWorkspacesDependencies(db, async (headers: Headers) => {
      const userId = headers.get('x-test-user');
      return userId ? { id: userId, name: 'TEST-ONLY Member', role: 'user' } : null;
    });
    const { getSessionUser, findMembership } = dependencies;
    return createApp({
      corsOrigins: [],
      authHandler: new Hono() as never,
      inboxRoutes: new Hono() as never,
      workspaceRoutes: new Hono() as never,
      productRoutes: createProductRoutes({
        db,
        getSessionUser,
        findMembership,
        createProduct: (request) => createProduct(db, request, catalogWritePolicy),
        adjustStock: (request) => adjustStock(db, request, catalogWritePolicy),
        createEnabled: gates.catalog,
        stockAdjustEnabled: gates.catalog,
      }),
      orderCustomerRoutes: createOrderCustomerRoutes({
        getSessionUser,
        findMembership,
        searchCustomers: (request) => searchOrderCustomers(db, request),
        createEnabled: gates.orders,
      }),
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
        captureHistoryActor: fixturePaymentHistoryActor(db, getSessionUser),
        writesEnabled: gates.orders,
      }),
    });
  }

  type App = ReturnType<typeof composeApp>;

  /** Builds the typed Hono RPC client for one signed-in actor (or nobody), sending the order contract Accept header the real client sends. */
  function clientFor(app: App, actor: CatalogActor | null) {
    // Routes each typed call into the in-process app with the actor's session header; no network is involved.
    const sendInProcess: typeof fetch = async (input, init) => {
      const headers = new Headers(init?.headers);
      if (actor) headers.set('x-test-user', actor.userId);
      if (!headers.has('accept')) headers.set('accept', ORDER_CONTRACT_ACCEPT_VALUE);
      return app.request(input, { ...init, headers });
    };
    return hc<AppType>(BASE_URL, { fetch: sendInProcess });
  }

  /** The typed workspace-scoped endpoints for one actor, bound to the given workspace (the seller's by default). */
  function api(app: App, actor: CatalogActor | null, workspaceId: string = seller.workspaceId) {
    const ws = clientFor(app, actor).api.workspaces[':workspaceId'];
    const param = { workspaceId };
    const withKey = (key: string) => ({ headers: { 'idempotency-key': key } });
    const orderParam = (orderId: string) => ({ workspaceId, orderId });
    return {
      createProduct: (key: string, name = 'TEST-ONLY Cotton kurta') =>
        ws.products.$post(
          {
            param,
            json: {
              name,
              variants: [
                {
                  label: 'M / Blue',
                  sku: `KUR-${randomUUID().slice(0, 8)}`,
                  salePriceMinor: UNIT_PRICE_MINOR,
                  purchasePriceMinor: 70000,
                  taxBasisPoints: TAX_BASIS_POINTS,
                },
              ],
            },
          },
          withKey(key)
        ),
      adjustStock: (variantId: string, quantity: number, key: string) =>
        ws.products.variants[':variantId']['stock-adjustments'].$post(
          { param: { workspaceId, variantId }, json: { quantity, reason: 'Opening stock count' } },
          withKey(key)
        ),
      readVariants: (productId: string) =>
        ws.products.variants.$get({ param, query: { productId } }),
      searchCustomers: (search: string) =>
        ws['order-customers'].search.$post({ param, json: { search } }),
      createOrder: (
        key: string,
        customerId: string,
        variantId: string,
        quantity: number,
        discountMinor = 0
      ) =>
        ws.orders.$post(
          {
            param,
            json: {
              customerId,
              lines: [{ variantId, quantity, discountMinor }],
              shippingMinor: 0,
              shippingAddress: SHIPPING_ADDRESS,
            },
          },
          withKey(key)
        ),
      listOrders: () => ws.orders.$get({ param, query: {} }),
      readOrder: (orderId: string) => ws.orders[':orderId'].$get({ param: orderParam(orderId) }),
      confirm: (orderId: string) =>
        ws.orders[':orderId'].confirm.$post({ param: orderParam(orderId) }),
      process: (orderId: string) =>
        ws.orders[':orderId'].process.$post({ param: orderParam(orderId) }),
      pack: (orderId: string, expectedVersion: number) =>
        ws.orders[':orderId'].pack.$post({
          param: orderParam(orderId),
          json: { expectedVersion },
        }),
      unpack: (orderId: string, expectedVersion: number) =>
        ws.orders[':orderId'].unpack.$post({
          param: orderParam(orderId),
          json: { expectedVersion },
        }),
      ship: (orderId: string) => ws.orders[':orderId'].ship.$post({ param: orderParam(orderId) }),
      deliver: (orderId: string) =>
        ws.orders[':orderId'].deliver.$post({ param: orderParam(orderId) }),
      cancel: (orderId: string) =>
        ws.orders[':orderId'].cancel.$post({ param: orderParam(orderId) }),
      requestReturn: (orderId: string) =>
        ws.orders[':orderId'].return.request.$post({ param: orderParam(orderId) }),
      approveReturn: (orderId: string) =>
        ws.orders[':orderId'].return.approve.$post({ param: orderParam(orderId) }),
      receiveReturn: (orderId: string) =>
        ws.orders[':orderId'].return.receive.$post({ param: orderParam(orderId) }),
      closeReturn: (orderId: string) =>
        ws.orders[':orderId'].return.close.$post({ param: orderParam(orderId) }),
      restock: (orderId: string, lines: { orderItemId: string; quantity: number }[]) =>
        ws.orders[':orderId'].return.restock.$post({
          param: orderParam(orderId),
          json: { lines },
        }),
      pay: (orderId: string, key: string, amountMinor: number, method: 'upi' | 'cash' = 'upi') =>
        ws.orders[':orderId'].payments.$post(
          {
            param: orderParam(orderId),
            json: { amountMinor, method, reference: `TEST-ONLY-${key}` },
          },
          withKey(key)
        ),
      refund: (orderId: string, key: string, amountMinor: number) =>
        ws.orders[':orderId'].refunds.$post(
          {
            param: orderParam(orderId),
            json: { amountMinor, method: 'upi', reference: `TEST-ONLY-${key}` },
          },
          withKey(key)
        ),
      paymentHistory: (orderId: string) =>
        ws.orders[':orderId']['payment-history'].$get({
          param: orderParam(orderId),
          query: {},
        }),
    };
  }

  /** Sends a raw request (for malformed or unauthenticated cases the typed client rightly cannot express). */
  function raw(
    app: App,
    actor: CatalogActor | null,
    path: string,
    init: { method?: string; body?: unknown; key?: string; workspaceId?: string } = {}
  ) {
    const headers: Record<string, string> = { accept: ORDER_CONTRACT_ACCEPT_VALUE };
    if (actor) headers['x-test-user'] = actor.userId;
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    if (init.key) headers['idempotency-key'] = init.key;
    return app.request(`/api/workspaces/${init.workspaceId ?? seller.workspaceId}${path}`, {
      method: init.method ?? 'GET',
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  }

  /** Asserts the status and returns the order parsed through the strict step contract, so any leaked field fails. */
  async function expectOrder(response: ResponseLike, status = 200) {
    expect(response.status).toBe(status);
    return orderStepResponseSchema.parse(await response.json()).order;
  }

  /** Asserts the status and returns the order detail parsed through the strict detail contract. */
  async function expectDetail(response: ResponseLike) {
    expect(response.status).toBe(200);
    return orderDetailResponseSchema.parse(await response.json()).order;
  }

  /** Asserts an error status and returns the error code and field messages the API answered with. */
  async function expectError(response: ResponseLike, status: number) {
    expect(response.status).toBe(status);
    const body = z
      .object({
        error: z.object({ code: z.string(), fields: z.record(z.string(), z.string()).optional() }),
      })
      .parse(await response.json());
    return body.error;
  }

  /** Creates the seller's product through the catalog API and stocks it through the stock-adjustment API. */
  async function seedProduct(app: App, stock = OPENING_STOCK): Promise<SeedProductResult> {
    const admin = api(app, seller);
    const created = await admin.createProduct(`seed-product-${randomUUID()}`);
    expect(created.status).toBe(201);
    const { product } = createdProductSchema.parse(await created.json());
    const variantId = product.variants[0]!.id;
    const adjusted = await admin.adjustStock(variantId, stock, `seed-stock-${randomUUID()}`);
    expect(adjusted.status).toBe(201);
    return { productId: product.id, variantId };
  }

  /** Inserts a synthetic customer straight into the table: the API has no customer-create route yet (reported gap). */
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
        email: 'asha.acceptance@example.test',
        ...overrides,
      })
      .returning();
    return customer!.id;
  }

  /** The seller's product, stock and customer, ready for an order. */
  async function seedShop(app: App) {
    const product = await seedProduct(app);
    const customerId = await seedCustomer();
    return { ...product, customerId };
  }

  /** Creates and confirms an order as the agent, returning it and the expected total from the contract's own money rules. */
  async function createConfirmedOrder(
    app: App,
    shop: { customerId: string; variantId: string },
    quantity: number
  ) {
    const agentApi = api(app, agent);
    const created = await expectOrder(
      await agentApi.createOrder(
        `order-${randomUUID()}`,
        shop.customerId,
        shop.variantId,
        quantity
      ),
      201
    );
    const confirmed = await expectOrder(await agentApi.confirm(created.id));
    return confirmed;
  }

  /** The variant's stock counts straight from the table. */
  async function stockLevel(variantId: string) {
    const [row] = await db
      .select({ onHand: productVariants.onHand, reserved: productVariants.reserved })
      .from(productVariants)
      .where(eq(productVariants.id, variantId));
    return row!;
  }

  /** The stock movement kinds and quantities recorded so far, in write order. */
  async function movements() {
    const rows = await db.select().from(stockMovements).orderBy(asc(stockMovements.createdAt));
    return rows.map((row) => `${row.kind}:${row.quantity}`).sort();
  }

  /** Everything the API may write, for proving a refused request wrote nothing. */
  async function worldSnapshot() {
    return {
      orders: await db.select().from(orders).orderBy(asc(orders.orderSequence)),
      items: await db.select().from(orderItems).orderBy(asc(orderItems.id)),
      variants: await db.select().from(productVariants).orderBy(asc(productVariants.id)),
      movements: await db.select().from(stockMovements).orderBy(asc(stockMovements.id)),
      payments: await db.select().from(orderPaymentEntries).orderBy(asc(orderPaymentEntries.id)),
    };
  }

  /** Collects every object key in a JSON value, for scanning an answer for fields that must stay server-side. */
  function collectKeys(value: unknown, found: string[] = []): string[] {
    if (Array.isArray(value)) {
      for (const entry of value) collectKeys(entry, found);
    } else if (value && typeof value === 'object') {
      for (const [key, entry] of Object.entries(value)) {
        found.push(key);
        collectKeys(entry, found);
      }
    }
    return found;
  }

  describe('delivered order journey', () => {
    it('takes a synthetic customer from catalog and stock through payment, fulfilment, return, restock and refund with the four states independent', async () => {
      const app = composeApp();
      const shop = await seedShop(app);
      const admin = api(app, seller);
      const agentApi = api(app, agent);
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

      const variants = await admin.readVariants(shop.productId);
      expect(variants.status).toBe(200);
      expect(await stockLevel(shop.variantId)).toEqual({ onHand: OPENING_STOCK, reserved: 0 });

      // The seller finds the customer through the private picker, which shows only the last four digits.
      const picked = customerPickerResponseSchema.parse(
        await (await agentApi.searchCustomers('Asha')).json()
      );
      expect(picked.items).toEqual([
        { customerId: shop.customerId, displayName: CUSTOMER_NAME, phoneLast4: '0142' },
      ]);

      const timeline: string[] = [];
      /** Records the four independent states after a step. */
      const note = (label: string, order: Awaited<ReturnType<typeof expectOrder>>) =>
        timeline.push(
          [
            label,
            order.status,
            order.paymentStatus,
            order.fulfilmentStatus,
            order.returnStatus,
          ].join('|')
        );

      const created = await expectOrder(
        await agentApi.createOrder('journey-create', shop.customerId, shop.variantId, quantity),
        201
      );
      note('created', created);
      expect(created.totals).toEqual(expectedTotals);
      expect(created.items[0]).toMatchObject({
        variantId: shop.variantId,
        quantity,
        unitPriceMinor: UNIT_PRICE_MINOR,
        taxBasisPoints: TAX_BASIS_POINTS,
      });
      expect(created.customerId).toBe(shop.customerId);
      expect(await stockLevel(shop.variantId)).toEqual({ onHand: OPENING_STOCK, reserved: 0 });

      note('confirmed', await expectOrder(await agentApi.confirm(created.id)));
      expect(await stockLevel(shop.variantId)).toEqual({ onHand: OPENING_STOCK, reserved: 2 });

      // Advance payment: a partial UPI payment moves only the payment state.
      const advance = Math.floor(expectedTotals.totalMinor / 2);
      const advanced = recordLedgerEntryResponseSchema.parse(
        await (await agentApi.pay(created.id, 'journey-advance', advance)).json()
      );
      expect(advanced.ledger).toMatchObject({
        paymentStatus: 'partially_paid',
        paidMinor: advance,
        remainingMinor: expectedTotals.totalMinor - advance,
      });
      note('advance-paid', await expectDetail(await agentApi.readOrder(created.id)));

      note('processing', await expectOrder(await agentApi.process(created.id)));
      const beforePack = await expectDetail(await agentApi.readOrder(created.id));
      const packed = await expectOrder(await agentApi.pack(created.id, beforePack.version));
      note('packed', packed);

      // Cancelling a packed order is refused and writes nothing; stock stays reserved.
      const packedSnapshot = await worldSnapshot();
      await expectError(await agentApi.cancel(created.id), 422);
      expect(await worldSnapshot()).toEqual(packedSnapshot);

      note('shipped', await expectOrder(await agentApi.ship(created.id)));
      expect(await stockLevel(shop.variantId)).toEqual({ onHand: 8, reserved: 0 });
      note('delivered', await expectOrder(await agentApi.deliver(created.id)));

      // The balance is collected after delivery; an overpayment is refused.
      const remaining = expectedTotals.totalMinor - advance;
      await expectError(await agentApi.pay(created.id, 'journey-overpay', remaining + 1), 422);
      const settled = recordLedgerEntryResponseSchema.parse(
        await (await agentApi.pay(created.id, 'journey-balance', remaining, 'cash')).json()
      );
      expect(settled.ledger).toMatchObject({ paymentStatus: 'paid', remainingMinor: 0 });
      note('paid', await expectDetail(await agentApi.readOrder(created.id)));

      // Return: request, approve, receive, then restock one inspected unit; nothing else moves.
      note('return-requested', await expectOrder(await agentApi.requestReturn(created.id)));
      note('return-approved', await expectOrder(await agentApi.approveReturn(created.id)));
      note('return-received', await expectOrder(await agentApi.receiveReturn(created.id)));
      expect(await stockLevel(shop.variantId)).toEqual({ onHand: 8, reserved: 0 });
      const lineId = created.items[0]!.lineId;
      const restockResponse = await agentApi.restock(created.id, [
        { orderItemId: lineId, quantity: 1 },
      ]);
      expect(restockResponse.status).toBe(200);
      expect(restockReturnResponseSchema.parse(await restockResponse.json()).restocked).toEqual([
        { orderItemId: lineId, quantity: 1 },
      ]);
      expect(await stockLevel(shop.variantId)).toEqual({ onHand: 9, reserved: 0 });
      note('return-closed', await expectOrder(await agentApi.closeReturn(created.id)));

      // The refund needs the admin; the agent role cannot record one.
      const refundMinor = Math.floor(expectedTotals.totalMinor / 2);
      await expectError(await agentApi.refund(created.id, 'journey-refund', refundMinor), 403);
      const refunded = recordLedgerEntryResponseSchema.parse(
        await (await admin.refund(created.id, 'journey-refund', refundMinor)).json()
      );
      expect(refunded.ledger).toMatchObject({
        refundedMinor: refundMinor,
        netMinor: expectedTotals.totalMinor - refundMinor,
      });
      expect(refunded.ledger.paymentStatus).toBe(
        derivePaymentStatus(expectedTotals.totalMinor, [
          { kind: 'payment', amountMinor: advance },
          { kind: 'payment', amountMinor: remaining },
          { kind: 'refund', amountMinor: refundMinor },
        ])
      );
      note('refunded', await expectDetail(await agentApi.readOrder(created.id)));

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

      // The ledgers hold exactly what happened, once each.
      expect(await movements()).toEqual(['adjustment:10', 'deduct:2', 'reserve:2', 'restock:1']);
      const history = paymentHistoryResponseSchema.parse(
        await (await admin.paymentHistory(created.id)).json()
      );
      expect(history.items.map((item) => `${item.kind}:${item.amountMinor}`).sort()).toEqual(
        [`payment:${advance}`, `payment:${remaining}`, `refund:${refundMinor}`].sort()
      );
      expect(await db.select().from(orderPaymentEntries)).toHaveLength(3);

      // The order list and detail agree with the ledger, and the stored line snapshot is unchanged.
      const listed = listOrdersResponseSchema.parse(await (await agentApi.listOrders()).json());
      expect(listed.items).toEqual([
        expect.objectContaining({ id: created.id, status: 'delivered', returnStatus: 'closed' }),
      ]);
      await db
        .update(productVariants)
        .set({ salePriceMinor: UNIT_PRICE_MINOR * 2 })
        .where(eq(productVariants.id, shop.variantId));
      const after = await expectDetail(await agentApi.readOrder(created.id));
      expect(after.items[0]).toMatchObject({ unitPriceMinor: UNIT_PRICE_MINOR });
      expect(after.totals).toEqual(expectedTotals);
    });
  });

  describe('cancelled order journey', () => {
    it('cancels only after unpack, releases the reservation once, keeps the advance in the ledger and refunds it separately', async () => {
      const app = composeApp();
      const shop = await seedShop(app);
      const admin = api(app, seller);
      const agentApi = api(app, agent);
      const confirmed = await createConfirmedOrder(app, shop, 3);
      expect(await stockLevel(shop.variantId)).toEqual({ onHand: OPENING_STOCK, reserved: 3 });

      const advance = 100000;
      await agentApi.pay(confirmed.id, 'cancel-advance', advance);
      await expectOrder(await agentApi.process(confirmed.id));
      const detail = await expectDetail(await agentApi.readOrder(confirmed.id));
      const packed = await expectOrder(await agentApi.pack(confirmed.id, detail.version));
      expect(packed.fulfilmentStatus).toBe('packed');

      const packedSnapshot = await worldSnapshot();
      await expectError(await agentApi.cancel(confirmed.id), 422);
      expect(await worldSnapshot()).toEqual(packedSnapshot);

      const unpacked = await expectOrder(await agentApi.unpack(confirmed.id, packed.version));
      expect(unpacked.fulfilmentStatus).not.toBe('packed');
      const cancelled = await expectOrder(await agentApi.cancel(confirmed.id));
      expect(cancelled).toMatchObject({ status: 'cancelled', paymentStatus: 'partially_paid' });
      expect(await stockLevel(shop.variantId)).toEqual({ onHand: OPENING_STOCK, reserved: 0 });
      expect(await movements()).toEqual(['adjustment:10', 'release:3', 'reserve:3']);

      // A second cancel is a replay: same answer, nothing written.
      const settled = await worldSnapshot();
      expect(await expectOrder(await agentApi.cancel(confirmed.id))).toEqual(cancelled);
      expect(await worldSnapshot()).toEqual(settled);

      // A cancelled order takes no further payment, keeps no collectable balance, and its advance is refundable.
      const terminalDetail = await expectDetail(await agentApi.readOrder(confirmed.id));
      expect(terminalDetail.payment).toMatchObject({
        paidMinor: advance,
        refundedMinor: 0,
        remainingMinor: 0,
      });
      await expectError(await agentApi.pay(confirmed.id, 'cancel-late', 1000), 422);
      await expectError(await agentApi.refund(confirmed.id, 'cancel-refund', advance), 403);
      const refund = recordLedgerEntryResponseSchema.parse(
        await (await admin.refund(confirmed.id, 'cancel-refund', advance)).json()
      );
      expect(refund.ledger.paymentStatus).toBe('refunded');
      expect(await stockLevel(shop.variantId)).toEqual({ onHand: OPENING_STOCK, reserved: 0 });
      expect(await movements()).toEqual(['adjustment:10', 'release:3', 'reserve:3']);
    });
  });

  describe('duplicate and concurrent request semantics', () => {
    it('replays a create with the same key and body, and refuses the same key with another body or no valid key', async () => {
      const app = composeApp();
      const shop = await seedShop(app);
      const agentApi = api(app, agent);
      const first = await expectOrder(
        await agentApi.createOrder('dup-create', shop.customerId, shop.variantId, 2),
        201
      );
      const replay = await expectOrder(
        await agentApi.createOrder('dup-create', shop.customerId, shop.variantId, 2),
        200
      );
      expect(replay).toEqual(first);

      const conflict = await expectError(
        await agentApi.createOrder('dup-create', shop.customerId, shop.variantId, 3),
        409
      );
      expect(conflict.code).toBe(API_ERROR_CODES.IDEMPOTENCY_CONFLICT);

      const body = {
        customerId: shop.customerId,
        lines: [{ variantId: shop.variantId, quantity: 1, discountMinor: 0 }],
        shippingMinor: 0,
        shippingAddress: SHIPPING_ADDRESS,
      };
      for (const key of [undefined, 'has space', 'x'.repeat(129)]) {
        const refused = await raw(app, agent, '/orders', { method: 'POST', body, key });
        expect((await expectError(refused, 422)).code).toBe(API_ERROR_CODES.VALIDATION_FAILED);
      }
      expect(await db.select().from(orders)).toHaveLength(1);
    });

    it('creates exactly one order when the same create arrives five times at once', async () => {
      const app = composeApp();
      const shop = await seedShop(app);
      const agentApi = api(app, agent);
      const responses = await Promise.all(
        Array.from({ length: 5 }, () =>
          agentApi.createOrder('dup-parallel-create', shop.customerId, shop.variantId, 2)
        )
      );
      const statuses = responses.map((response) => response.status).sort();
      expect(statuses).toEqual([200, 200, 200, 200, 201]);
      const ids = new Set(
        await Promise.all(
          responses.map(async (response) => (await expectOrder(response, response.status)).id)
        )
      );
      expect(ids.size).toBe(1);
      expect(await db.select().from(orders)).toHaveLength(1);
      expect(await stockLevel(shop.variantId)).toEqual({ onHand: OPENING_STOCK, reserved: 0 });
    });

    it('reserves stock once when confirm arrives repeatedly and concurrently', async () => {
      const app = composeApp();
      const shop = await seedShop(app);
      const agentApi = api(app, agent);
      const created = await expectOrder(
        await agentApi.createOrder('dup-confirm', shop.customerId, shop.variantId, 4),
        201
      );
      const responses = await Promise.all(
        Array.from({ length: 5 }, () => agentApi.confirm(created.id))
      );
      for (const response of responses) {
        expect((await expectOrder(response)).status).toBe('confirmed');
      }
      expect(await agentApi.confirm(created.id)).toMatchObject({ status: 200 });
      expect(await stockLevel(shop.variantId)).toEqual({ onHand: OPENING_STOCK, reserved: 4 });
      expect(await movements()).toEqual(['adjustment:10', 'reserve:4']);
    });

    it('records one payment for a repeated key, refuses the same key with another amount, and never overpays under concurrent different keys', async () => {
      const app = composeApp();
      const shop = await seedShop(app);
      const agentApi = api(app, agent);
      const order = await createConfirmedOrder(app, shop, 1);
      const total = order.totals.totalMinor;

      const parallel = await Promise.all(
        Array.from({ length: 5 }, () => agentApi.pay(order.id, 'dup-pay', 1000))
      );
      expect(parallel.map((response) => response.status).sort()).toEqual([200, 200, 200, 200, 201]);
      expect(await db.select().from(orderPaymentEntries)).toHaveLength(1);

      const mismatch = await expectError(await agentApi.pay(order.id, 'dup-pay', 2000), 409);
      expect(mismatch.code).toBe(API_ERROR_CODES.IDEMPOTENCY_CONFLICT);
      expect(await db.select().from(orderPaymentEntries)).toHaveLength(1);

      // Two different keys each trying to pay the whole remaining amount: exactly one can win.
      const remaining = total - 1000;
      const race = await Promise.all([
        agentApi.pay(order.id, 'race-a', remaining),
        agentApi.pay(order.id, 'race-b', remaining),
      ]);
      expect(race.map((response) => response.status).sort()).toEqual([201, 422]);
      const [row] = await db.select().from(orders).where(eq(orders.id, order.id));
      expect(row!.paymentStatus).toBe('paid');
      expect(await db.select().from(orderPaymentEntries)).toHaveLength(2);
    });

    it('refuses a stale pack version with 409 and a replayed pack with the current version succeeds without a second write', async () => {
      const app = composeApp();
      const shop = await seedShop(app);
      const agentApi = api(app, agent);
      const order = await createConfirmedOrder(app, shop, 1);
      const staleVersion = order.version;
      const processed = await expectOrder(await agentApi.process(order.id));
      expect(processed.version).toBeGreaterThan(staleVersion);

      const stale = await expectError(await agentApi.pack(order.id, staleVersion), 409);
      expect(stale.code).toBe(API_ERROR_CODES.ORDER_VERSION_CONFLICT);
      expect((await expectDetail(await agentApi.readOrder(order.id))).fulfilmentStatus).not.toBe(
        'packed'
      );

      const packed = await expectOrder(await agentApi.pack(order.id, processed.version));
      const settled = await worldSnapshot();
      const replay = await expectOrder(await agentApi.pack(order.id, processed.version));
      expect(replay).toEqual(packed);
      expect(await worldSnapshot()).toEqual(settled);
    });

    it('restocks a returned line once, replays an identical restock, and refuses a different quantity or more than was deducted', async () => {
      const app = composeApp();
      const shop = await seedShop(app);
      const agentApi = api(app, agent);
      const order = await createConfirmedOrder(app, shop, 3);
      await expectOrder(await agentApi.process(order.id));
      const detail = await expectDetail(await agentApi.readOrder(order.id));
      await expectOrder(await agentApi.pack(order.id, detail.version));
      await expectOrder(await agentApi.ship(order.id));
      await expectOrder(await agentApi.deliver(order.id));
      await expectOrder(await agentApi.requestReturn(order.id));
      await expectOrder(await agentApi.approveReturn(order.id));

      const lineId = order.items[0]!.lineId;
      // Restock before the goods are received is refused, and writes nothing.
      const early = await expectError(
        await agentApi.restock(order.id, [{ orderItemId: lineId, quantity: 1 }]),
        422
      );
      expect(early.fields).toBeDefined();
      expect(await movements()).toEqual(['adjustment:10', 'deduct:3', 'reserve:3']);

      await expectOrder(await agentApi.receiveReturn(order.id));
      const first = await agentApi.restock(order.id, [{ orderItemId: lineId, quantity: 2 }]);
      expect(first.status).toBe(200);
      expect(await stockLevel(shop.variantId)).toEqual({
        onHand: OPENING_STOCK - 3 + 2,
        reserved: 0,
      });

      const settled = await worldSnapshot();
      const replay = await agentApi.restock(order.id, [{ orderItemId: lineId, quantity: 2 }]);
      expect(replay.status).toBe(200);
      expect(await worldSnapshot()).toEqual(settled);

      const different = await expectError(
        await agentApi.restock(order.id, [{ orderItemId: lineId, quantity: 1 }]),
        409
      );
      expect(different.code).toBe(API_ERROR_CODES.IDEMPOTENCY_CONFLICT);
      // More than was deducted at shipment is a validation failure, checked before the replay conflict.
      const excess = await expectError(
        await agentApi.restock(order.id, [{ orderItemId: lineId, quantity: 4 }]),
        422
      );
      expect(excess.code).toBe(API_ERROR_CODES.VALIDATION_FAILED);
      expect(await worldSnapshot()).toEqual(settled);
      expect(await movements()).toEqual(['adjustment:10', 'deduct:3', 'reserve:3', 'restock:2']);
    });
  });

  describe('authentication, authorization, privacy and tenancy', () => {
    it('answers 401 to every read and write without a session, and writes nothing', async () => {
      const app = composeApp();
      const shop = await seedShop(app);
      const order = await createConfirmedOrder(app, shop, 1);
      const before = await worldSnapshot();
      const id = order.id;
      const writes: [string, string, unknown?][] = [
        ['POST', '/orders', { customerId: shop.customerId }],
        ['POST', `/orders/${id}/confirm`],
        ['POST', `/orders/${id}/process`],
        ['POST', `/orders/${id}/pack`, { expectedVersion: 1 }],
        ['POST', `/orders/${id}/ship`],
        ['POST', `/orders/${id}/deliver`],
        ['POST', `/orders/${id}/cancel`],
        ['POST', `/orders/${id}/return/request`],
        ['POST', `/orders/${id}/return/restock`, { lines: [] }],
        ['POST', `/orders/${id}/payments`, { amountMinor: 1, method: 'upi' }],
        ['POST', `/orders/${id}/refunds`, { amountMinor: 1, method: 'upi' }],
        ['POST', '/products', {}],
        ['POST', `/products/variants/${shop.variantId}/stock-adjustments`, {}],
        ['POST', '/order-customers/search', { search: 'Asha' }],
        ['GET', '/orders'],
        ['GET', `/orders/${id}`],
        ['GET', `/orders/${id}/payment-history`],
        ['GET', `/products/variants?productId=${shop.productId}`],
      ];
      for (const [method, path, body] of writes) {
        const response = await raw(app, null, path, { method, body, key: 'anon-key' });
        expect([method, path, response.status]).toEqual([method, path, 401]);
      }
      expect(await worldSnapshot()).toEqual(before);
    });

    it('answers 404 to a member of another workspace on every route, leaks nothing, and writes nothing', async () => {
      const app = composeApp();
      const shop = await seedShop(app);
      const order = await createConfirmedOrder(app, shop, 1);
      const before = await worldSnapshot();
      const id = order.id;
      const routes: [string, string, unknown?][] = [
        ['GET', '/orders'],
        ['GET', `/orders/${id}`],
        ['GET', `/orders/${id}/payment-history`],
        ['POST', '/orders', { customerId: shop.customerId }],
        ['POST', `/orders/${id}/confirm`],
        ['POST', `/orders/${id}/process`],
        ['POST', `/orders/${id}/cancel`],
        ['POST', `/orders/${id}/payments`, { amountMinor: 1, method: 'upi' }],
        ['POST', `/orders/${id}/refunds`, { amountMinor: 1, method: 'upi' }],
        ['POST', '/order-customers/search', { search: 'Asha' }],
        ['GET', `/products/variants?productId=${shop.productId}`],
        ['POST', `/products/variants/${shop.variantId}/stock-adjustments`, { quantity: 5 }],
      ];
      for (const [method, path, body] of routes) {
        const response = await raw(app, rival, path, { method, body, key: 'rival-key' });
        expect([method, path, response.status]).toEqual([method, path, 404]);
        const text = await response.text();
        expect(text).not.toContain(CUSTOMER_NAME);
        expect(text).not.toContain(id);
      }
      expect(await worldSnapshot()).toEqual(before);
    });

    it('treats another workspace’s order, customer and variant ids as nonexistent from inside a workspace of its own', async () => {
      const app = composeApp();
      const shop = await seedShop(app);
      const order = await createConfirmedOrder(app, shop, 1);
      const before = await worldSnapshot();
      const rivalApi = api(app, rival, rival.workspaceId);
      const rivalCustomer = await seedCustomer(rival.workspaceId, {
        displayName: 'TEST-ONLY Rival Customer',
        phoneE164: '+12025550177',
      });

      await expectError(await rivalApi.readOrder(order.id), 404);
      await expectError(await rivalApi.confirm(order.id), 404);
      await expectError(await rivalApi.cancel(order.id), 404);
      await expectError(await rivalApi.pay(order.id, 'rival-pay', 1000), 404);
      await expectError(await rivalApi.paymentHistory(order.id), 404);
      expect(
        listOrdersResponseSchema.parse(await (await rivalApi.listOrders()).json()).items
      ).toEqual([]);

      // Their own customer is found, ours never is, even by an exact name search.
      const own = customerPickerResponseSchema.parse(
        await (await rivalApi.searchCustomers('Rival')).json()
      );
      expect(own.items.map((item) => item.customerId)).toEqual([rivalCustomer]);
      const foreign = customerPickerResponseSchema.parse(
        await (await rivalApi.searchCustomers('Asha')).json()
      );
      expect(foreign.items).toEqual([]);

      // Using our customer or variant inside their workspace creates nothing.
      const crossCustomer = await rivalApi.createOrder(
        'rival-cross-customer',
        shop.customerId,
        shop.variantId,
        1
      );
      const customerRefusal = await expectError(crossCustomer, 422);
      expect(customerRefusal.code).toBe(API_ERROR_CODES.VALIDATION_FAILED);
      const crossVariant = await rivalApi.createOrder(
        'rival-cross-variant',
        rivalCustomer,
        shop.variantId,
        1
      );
      const variantRefusal = await expectError(crossVariant, 422);
      expect(variantRefusal.code).toBe(API_ERROR_CODES.VALIDATION_FAILED);
      expect(await worldSnapshot()).toEqual(before);
    });

    it('keeps the order-write gate and the catalog-write gate independent of each other', async () => {
      const open = composeApp();
      const shop = await seedShop(open);

      const ordersOnly = composeApp({ orders: true, catalog: false });
      expect((await api(ordersOnly, seller).createProduct('gate-catalog-off')).status).toBe(503);
      expect(
        (
          await api(ordersOnly, agent).createOrder(
            'gate-orders-on',
            shop.customerId,
            shop.variantId,
            1
          )
        ).status
      ).toBe(201);

      const catalogOnly = composeApp({ orders: false, catalog: true });
      expect((await api(catalogOnly, seller).createProduct('gate-catalog-on')).status).toBe(201);
      expect(
        (
          await api(catalogOnly, agent).createOrder(
            'gate-orders-off',
            shop.customerId,
            shop.variantId,
            1
          )
        ).status
      ).toBe(503);
      expect(await db.select().from(orders)).toHaveLength(1);
    });

    it('lets the agent role create, confirm and take payments but not refund, edit the catalog or adjust stock', async () => {
      const app = composeApp();
      const shop = await seedShop(app);
      const agentApi = api(app, agent);
      const order = await createConfirmedOrder(app, shop, 1);
      expect((await agentApi.pay(order.id, 'role-pay', 1000)).status).toBe(201);

      expect(
        (await expectError(await agentApi.refund(order.id, 'role-refund', 500), 403)).code
      ).toBe(API_ERROR_CODES.FORBIDDEN);
      expect((await agentApi.createProduct('role-product')).status).toBe(403);
      expect((await agentApi.adjustStock(shop.variantId, 5, 'role-stock')).status).toBe(403);
      expect(await stockLevel(shop.variantId)).toEqual({ onHand: OPENING_STOCK, reserved: 1 });
      expect(await db.select().from(orderPaymentEntries)).toHaveLength(1);
    });

    it('stops a removed member at the workspace boundary on reads and writes, and keeps the reservation', async () => {
      const app = composeApp();
      const shop = await seedShop(app);
      const order = await createConfirmedOrder(app, shop, 2);
      await db
        .update(workspaceMembers)
        .set({ removedAt: new Date() })
        .where(eq(workspaceMembers.id, agent.memberId));
      const agentApi = api(app, agent);
      await expectError(await agentApi.readOrder(order.id), 404);
      await expectError(await agentApi.cancel(order.id), 404);
      await expectError(await agentApi.pay(order.id, 'removed-pay', 1000), 404);
      const [row] = await db.select().from(orders).where(eq(orders.id, order.id));
      expect(row!.status).toBe('confirmed');
      expect(await stockLevel(shop.variantId)).toEqual({ onHand: OPENING_STOCK, reserved: 2 });
    });

    it('answers 503 to every order, payment, picker and catalog write while the gates are off, and still serves reads', async () => {
      const open = composeApp();
      const shop = await seedShop(open);
      const order = await createConfirmedOrder(open, shop, 1);
      const before = await worldSnapshot();
      const closed = composeApp({ orders: false, catalog: false });
      const writes: [string, string, unknown?][] = [
        ['POST', '/orders', {}],
        ['POST', `/orders/${order.id}/confirm`],
        ['POST', `/orders/${order.id}/cancel`],
        ['POST', `/orders/${order.id}/process`],
        ['POST', `/orders/${order.id}/return/request`],
        ['POST', `/orders/${order.id}/payments`, { amountMinor: 1, method: 'upi' }],
        ['POST', '/order-customers/search', { search: 'Asha' }],
      ];
      for (const [method, path, body] of writes) {
        const response = await raw(closed, agent, path, { method, body, key: 'gate-key' });
        expect([method, path, response.status]).toEqual([method, path, 503]);
      }
      expect((await api(closed, seller).createProduct('gate-product')).status).toBe(503);
      expect((await api(closed, seller).refund(order.id, 'gate-refund', 1)).status).toBe(503);
      expect((await api(closed, agent).readOrder(order.id)).status).toBe(200);
      expect((await api(closed, agent).listOrders()).status).toBe(200);
      expect((await api(closed, agent).paymentHistory(order.id)).status).toBe(200);
      expect(await worldSnapshot()).toEqual(before);
    });

    it('answers a malformed order id with the same 404 as a missing one, so ids reveal nothing', async () => {
      const app = composeApp();
      await seedShop(app);
      const missing = randomUUID();
      for (const suffix of ['', '/confirm', '/cancel', '/process', '/payment-history']) {
        const method = suffix === '' || suffix === '/payment-history' ? 'GET' : 'POST';
        const absent = await raw(app, agent, `/orders/${missing}${suffix}`, { method });
        const malformed = await raw(app, agent, `/orders/not-a-uuid${suffix}`, { method });
        expect([suffix, absent.status]).toEqual([suffix, 404]);
        expect([suffix, malformed.status]).toEqual([suffix, 404]);
        expect(await malformed.json()).toEqual(await absent.json());
      }
    });

    it('exposes no tenant, idempotency, actor or cost fields, and no payment evidence or full phone number, anywhere in the agent-visible answers', async () => {
      const app = composeApp();
      const shop = await seedShop(app);
      const agentApi = api(app, agent);
      const order = await createConfirmedOrder(app, shop, 1);
      await agentApi.pay(order.id, 'privacy-pay', 1000);
      const readAnswers: unknown[] = [
        await (await agentApi.readOrder(order.id)).json(),
        await (await agentApi.listOrders()).json(),
        await (await agentApi.paymentHistory(order.id)).json(),
        await (await agentApi.searchCustomers('Asha')).json(),
        await (await agentApi.process(order.id)).json(),
      ];
      // The payment reply is the one answer that echoes the reference, to the member who typed it: it is part of the public ledger-entry contract.
      const replyToRecorder = await (await agentApi.pay(order.id, 'privacy-pay', 1000)).json();
      for (const answer of [...readAnswers, replyToRecorder]) {
        const keys = collectKeys(answer).filter((key) => FORBIDDEN_KEY_PATTERN.test(key));
        // recordedByMemberId is the documented, workspace-scoped public field.
        expect(keys.filter((key) => key !== 'recordedByMemberId')).toEqual([]);
        const text = JSON.stringify(answer);
        expect(text).not.toContain(CUSTOMER_PHONE);
        expect(text).not.toContain('asha.acceptance@example.test');
      }
      for (const answer of readAnswers) {
        expect(JSON.stringify(answer)).not.toContain('TEST-ONLY-privacy-pay');
      }
      const history = await agentApi.paymentHistory(order.id);
      expect(history.headers.get('cache-control')).toMatch(/no-store/);
      const picker = await agentApi.searchCustomers('Asha');
      expect(picker.headers.get('cache-control')).toMatch(/no-store/);
    });

    it('keeps an erased customer out of the picker', async () => {
      const app = composeApp();
      await seedProduct(app);
      await seedCustomer(seller.workspaceId, {
        displayName: 'TEST-ONLY Erased Person',
        phoneE164: '+12025550188',
        erasedAt: new Date(),
      });
      const picked = customerPickerResponseSchema.parse(
        await (await api(app, agent).searchCustomers('Erased')).json()
      );
      expect(picked.items).toEqual([]);
    });
  });
});
