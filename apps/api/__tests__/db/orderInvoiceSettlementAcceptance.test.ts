import { WorkspaceRole, type InvoiceDraftOrder } from '@repo/contracts';
import {
  customers,
  orderPaymentEntries,
  productVariants,
  workspaceMembers,
  type Database,
} from '@repo/database';
import { eq } from 'drizzle-orm';

// Test-only individual SDK wrappers, as in apiClientAcceptance.test.ts. No runtime dependency.
import {
  createActorBoundInvoiceDraftClient,
  InvoiceDraftAttemptRetiredError,
  readActorBoundInvoiceDraft,
  type InvoiceDraftReadAttempt,
} from '../../../../packages/api-client/src/actorBoundInvoiceDraft';
import { adjustStock } from '../../../../packages/api-client/src/adjustStock';
import { createOrder } from '../../../../packages/api-client/src/createOrder';
import { createProduct } from '../../../../packages/api-client/src/createProduct';
import { ApiError } from '../../../../packages/api-client/src/errors';
import { getOrderDetail, type OrderScope } from '../../../../packages/api-client/src/orderDetail';
import {
  confirmOrder,
  deliverOrder,
  packOrder,
  processOrder,
  recordOrderPayment,
  recordOrderRefund,
  shipOrder,
} from '../../../../packages/api-client/src/orderLifecycle';
import { getPaymentHistory } from '../../../../packages/api-client/src/paymentHistory';
import type { SessionUserReader } from '../../src/middleware/types';
import { createActorBoundInvoiceDraftRoutes } from '../../src/modules/orders/invoiceDraftRoutes';
import { getOrder } from '../../src/modules/orders/readOrders';
import { createWorkspacesDependencies } from '../../src/modules/workspaces/utils';
import {
  createClientHarness,
  HARNESS_BASE_URL,
  HARNESS_SESSION_COOKIE,
  snapshotWorld,
  type ClientHarness,
} from '../utils/apiClientHarness';
import { addCatalogMember, catalogTenant, type CatalogActor } from '../utils/productFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

const EXPECTED_TOTALS = {
  subtotalMinor: 20_000,
  discountMinor: 1_000,
  taxMinor: 950,
  shippingMinor: 500,
  totalMinor: 20_450,
};
const PAYMENT_ADVANCE = 7_000;
const PAYMENT_BALANCE = EXPECTED_TOTALS.totalMinor - PAYMENT_ADVANCE;
const REFUND_MINOR = 2_000;
const PRIVATE_PHONE = '+12025550142';
const PRIVATE_CUSTOMER = 'TEST-ONLY private customer';
const PRIVATE_SKU = 'TEST-ONLY private SKU';
const PRIVATE_ADDRESS = 'TEST-ONLY private delivery address';
const PRIVATE_NOTE = 'TEST-ONLY private order note';

/** Synthetic auth only, exactly the same cookie convention as the existing commerce harness. */
const readTestSession: SessionUserReader = async (headers) => {
  const cookie = headers
    .get('cookie')
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${HARNESS_SESSION_COOKIE}=`));
  const id = cookie?.slice(HARNESS_SESSION_COOKIE.length + 1);
  return id ? { id, name: 'TEST-ONLY member', role: 'user' } : null;
};

/** A controlled response barrier for retirement between real dispatch and SDK delivery. */
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/**
 * P0-26 acceptance of the staged, internally previewable invoice draft alongside already mounted
 * commerce routes. The draft route is deliberately mounted only in this test's disposable app;
 * production createApp, flags, invoice issuance, numbering, links, GST and sends remain unchanged.
 */
describe('synthetic order → staged private invoice draft → ledger → fulfilment acceptance (real Postgres)', () => {
  let test: TestDatabase;
  let db: Database;
  let seller: CatalogActor;
  let agent: CatalogActor;
  let rival: CatalogActor;
  let harness: ClientHarness;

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
    // Explicitly open only the synthetic commerce gates required to exercise this flow.
    harness = createClientHarness(db, { orders: true, manual: true, catalog: true, stock: true });
    const { getSessionUser, findMembership } = createWorkspacesDependencies(db, readTestSession);
    harness.app.route(
      '/',
      createActorBoundInvoiceDraftRoutes({
        getSessionUser,
        findMembership,
        readOrder: (input) => getOrder(db, input),
      })
    );
  });

  /** Creates the synthetic catalog, opening stock and order through the existing typed write paths. */
  async function seedOrder() {
    const admin = harness.clientFor(seller);
    const member = harness.clientFor(agent);
    const created = await createProduct(
      admin.client,
      seller.workspaceId,
      {
        name: 'TEST-ONLY shirt',
        variants: [
          {
            label: 'Medium',
            sku: PRIVATE_SKU,
            salePriceMinor: 10_000,
            taxBasisPoints: 500,
          },
        ],
      },
      { idempotencyKey: 'invoice-acceptance-product' }
    );
    const variantId = created.product.variants[0]!.id;
    await adjustStock(
      admin.client,
      { workspaceId: seller.workspaceId, variantId },
      { quantity: 5, reason: 'TEST-ONLY opening stock' },
      { idempotencyKey: 'invoice-acceptance-stock' }
    );
    const [customer] = await db
      .insert(customers)
      .values({
        workspaceId: seller.workspaceId,
        displayName: PRIVATE_CUSTOMER,
        phoneE164: PRIVATE_PHONE,
        email: 'private-customer@example.test',
      })
      .returning();
    // A nonzero discount requires orders.priceOverride. Create with the authorized admin;
    // the agent still exercises read, payment and fulfilment in the remaining journey.
    const { order } = await createOrder(
      admin.client,
      seller.workspaceId,
      {
        customerId: customer!.id,
        lines: [{ variantId, quantity: 2, discountMinor: 1_000 }],
        shippingMinor: 500,
        shippingAddress: {
          recipientName: PRIVATE_CUSTOMER,
          phone: PRIVATE_PHONE,
          line1: PRIVATE_ADDRESS,
          city: 'TEST-ONLY city',
          state: 'TEST-ONLY state',
          postalCode: '999999',
          country: 'IN',
        },
        notes: PRIVATE_NOTE,
      },
      { idempotencyKey: 'invoice-acceptance-order' }
    );
    expect(order.totals).toEqual(EXPECTED_TOTALS);
    expect(order).toMatchObject({
      customerId: customer!.id,
      shippingAddress: {
        recipientName: PRIVATE_CUSTOMER,
        phone: PRIVATE_PHONE,
        line1: PRIVATE_ADDRESS,
      },
      notes: PRIVATE_NOTE,
      items: [{ variantId, sku: PRIVATE_SKU }],
    });
    const scope: OrderScope = { workspaceId: seller.workspaceId, orderId: order.id };
    return { admin, member, scope, variantId, order, customerId: customer!.id };
  }

  /** The actual staged SDK uses a separate client and a captured per-opening proof, not the
   * generic commerce client. Record the real HTTP response boundary in the synthetic transport. */
  function draftClient(actor: CatalogActor | null, scope: OrderScope, expectedMemberId: string) {
    let current = true;
    let hold: {
      reached: ReturnType<typeof deferred>;
      release: ReturnType<typeof deferred>;
    } | null = null;
    const observations: {
      method: string;
      path: string;
      cache: RequestCache;
      cacheControl: string | null;
      status: number;
      body: unknown;
      responseErrorBody?: string;
    }[] = [];
    const client = createActorBoundInvoiceDraftClient(HARNESS_BASE_URL, {
      auth: {
        usesBrowserCookies: false,
        getCookie: () => (actor ? `${HARNESS_SESSION_COOKIE}=${actor.userId}` : null),
      },
      fetch: async (input, init) => {
        const request = new Request(input, init);
        const body: unknown = await request.clone().json();
        const response = await harness.app.fetch(request);
        observations.push({
          method: request.method,
          path: new URL(request.url).pathname,
          cache: request.cache,
          cacheControl: response.headers.get('cache-control'),
          status: response.status,
          body,
          ...(response.status !== 200 ? { responseErrorBody: await response.clone().text() } : {}),
        });
        if (hold) {
          hold.reached.resolve();
          await hold.release.promise;
        }
        return response;
      },
    });
    const attempt: InvoiceDraftReadAttempt = Object.freeze({
      client,
      ...scope,
      memberId: expectedMemberId,
      userId: actor?.userId ?? 'TEST-ONLY anonymous attempt',
      sessionId: 'TEST-ONLY session opening',
    });
    return {
      read: () =>
        readActorBoundInvoiceDraft(
          client,
          attempt,
          (candidate) => current && candidate === attempt
        ),
      observations,
      retire: () => {
        current = false;
      },
      holdNext: () => {
        hold = { reached: deferred(), release: deferred() };
        return hold;
      },
    };
  }

  /** Compares the draft against historical order detail and checks that no commerce row changes. */
  async function expectReadOnlyDraft(
    actor: CatalogActor,
    scope: OrderScope,
    detail: Awaited<ReturnType<typeof getOrderDetail>>
  ): Promise<InvoiceDraftOrder> {
    const before = await snapshotWorld(db);
    const side = draftClient(actor, scope, actor.memberId);
    const response = await side.read();
    expect(await snapshotWorld(db)).toEqual(before);
    expect(side.observations).toEqual([
      {
        method: 'POST',
        path: `/api/workspaces/${scope.workspaceId}/orders/${scope.orderId}/invoice-draft`,
        cache: 'no-store',
        cacheControl: 'private, no-store',
        status: 200,
        body: { expectedMemberId: actor.memberId },
      },
    ]);
    expect(response).toMatchObject({
      workspaceId: scope.workspaceId,
      memberId: actor.memberId,
      order: {
        id: detail.id,
        orderNumber: detail.orderNumber,
        version: detail.version,
        currency: detail.currency,
        status: detail.status,
        paymentStatus: detail.paymentStatus,
        totals: EXPECTED_TOTALS,
        payment: detail.payment,
        items: [
          {
            lineId: detail.items[0]!.lineId,
            productName: 'TEST-ONLY shirt',
            variantLabel: 'Medium',
            quantity: 2,
            unitPriceMinor: 10_000,
            taxBasisPoints: 500,
            discountMinor: 1_000,
            grossMinor: 20_000,
            netMinor: 19_000,
            taxMinor: 950,
            totalMinor: 19_950,
          },
        ],
      },
    });
    expect(Object.keys(response.order).sort()).toEqual(
      [
        'id',
        'version',
        'orderNumber',
        'currency',
        'status',
        'paymentStatus',
        'totals',
        'payment',
        'items',
      ].sort()
    );
    expect(Object.keys(response.order.items[0]!).sort()).toEqual(
      [
        'lineId',
        'productName',
        'variantLabel',
        'quantity',
        'unitPriceMinor',
        'taxBasisPoints',
        'discountMinor',
        'grossMinor',
        'netMinor',
        'taxMinor',
        'totalMinor',
      ].sort()
    );
    const encoded = JSON.stringify(response.order);
    for (const forbidden of [
      PRIVATE_CUSTOMER,
      PRIVATE_PHONE,
      PRIVATE_SKU,
      PRIVATE_ADDRESS,
      PRIVATE_NOTE,
      'private-customer@example.test',
      'TEST-ONLY advance reference',
    ]) {
      expect(encoded).not.toContain(forbidden);
    }
    return response.order;
  }

  it('keeps the internal draft equal to the historical order and ledger at each phase, without issuing an invoice or mutating commerce', async () => {
    const { admin, member, scope, variantId } = await seedOrder();
    const detail = () => getOrderDetail(member.client, scope);
    const created = await expectReadOnlyDraft(agent, scope, await detail());
    expect(created).toMatchObject({ status: 'new', paymentStatus: 'unpaid' });
    expect(created.payment).toMatchObject({
      paidMinor: 0,
      remainingMinor: EXPECTED_TOTALS.totalMinor,
    });

    await confirmOrder(member.client, scope);
    await recordOrderPayment(
      member.client,
      scope,
      { amountMinor: PAYMENT_ADVANCE, method: 'upi', reference: 'TEST-ONLY advance reference' },
      'invoice-acceptance-advance'
    );
    const advance = await expectReadOnlyDraft(agent, scope, await detail());
    expect(advance).toMatchObject({ status: 'confirmed', paymentStatus: 'partially_paid' });
    expect(advance.payment).toMatchObject({
      paidMinor: PAYMENT_ADVANCE,
      remainingMinor: PAYMENT_BALANCE,
    });

    await processOrder(member.client, scope);
    const processing = await detail();
    await packOrder(member.client, scope, processing.version);
    await shipOrder(member.client, scope);
    await deliverOrder(member.client, scope);
    await recordOrderPayment(
      member.client,
      scope,
      { amountMinor: PAYMENT_BALANCE, method: 'cash' },
      'invoice-acceptance-balance'
    );
    const settled = await expectReadOnlyDraft(agent, scope, await detail());
    expect(settled).toMatchObject({ status: 'delivered', paymentStatus: 'paid' });
    expect(settled.payment).toMatchObject({
      paidMinor: EXPECTED_TOTALS.totalMinor,
      remainingMinor: 0,
    });
    const [stock] = await db
      .select({ onHand: productVariants.onHand, reserved: productVariants.reserved })
      .from(productVariants)
      .where(eq(productVariants.id, variantId));
    expect(stock).toEqual({ onHand: 3, reserved: 0 });

    // A later catalog price is not the historical line price. The preview follows the immutable sale.
    await db
      .update(productVariants)
      .set({ salePriceMinor: 99_999 })
      .where(eq(productVariants.id, variantId));
    await recordOrderRefund(
      admin.client,
      scope,
      { amountMinor: REFUND_MINOR, method: 'upi' },
      'invoice-acceptance-refund'
    );
    const refunded = await expectReadOnlyDraft(agent, scope, await detail());
    expect(refunded).toMatchObject({ status: 'delivered', paymentStatus: 'partially_paid' });
    expect(refunded.payment).toMatchObject({
      paidMinor: EXPECTED_TOTALS.totalMinor,
      refundedMinor: REFUND_MINOR,
      remainingMinor: REFUND_MINOR,
    });
    expect(refunded.items).toEqual(created.items);
    expect(refunded.totals).toEqual(created.totals);

    const history = await getPaymentHistory(admin.client, scope, { limit: 25 });
    expect(history.items.map((entry) => `${entry.kind}:${entry.amountMinor}`).sort()).toEqual(
      [`payment:${PAYMENT_ADVANCE}`, `payment:${PAYMENT_BALANCE}`, `refund:${REFUND_MINOR}`].sort()
    );
    expect(await db.select().from(orderPaymentEntries)).toHaveLength(3);
  });

  it('refuses missing, foreign, mismatched and removed actors without exposing a private draft or changing any commerce row', async () => {
    const { scope, order, customerId } = await seedOrder();
    const before = await snapshotWorld(db);
    const cases = [
      { side: draftClient(null, scope, agent.memberId), status: 401 },
      { side: draftClient(rival, scope, rival.memberId), status: 404 },
      { side: draftClient(agent, scope, seller.memberId), status: 404 },
      {
        side: draftClient(rival, { ...scope, workspaceId: rival.workspaceId }, rival.memberId),
        status: 404,
      },
    ];
    for (const { side, status } of cases) {
      const error = await side.read().catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ApiError);
      expect(error).toMatchObject({ status });
      expect(JSON.stringify(error)).not.toContain(order.id);
      expect(JSON.stringify(error)).not.toContain(customerId);
      expect(JSON.stringify(error)).not.toContain(PRIVATE_CUSTOMER);
      expect(side.observations).toHaveLength(1);
      expect(side.observations[0]).toMatchObject({ status, cacheControl: 'private, no-store' });
      const refusal = side.observations[0]!.responseErrorBody;
      expect(typeof refusal).toBe('string');
      for (const privateValue of [
        order.id,
        customerId,
        PRIVATE_CUSTOMER,
        PRIVATE_PHONE,
        PRIVATE_NOTE,
      ]) {
        expect(refusal).not.toContain(privateValue);
      }
    }
    expect(await snapshotWorld(db)).toEqual(before);

    await db
      .update(workspaceMembers)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMembers.id, agent.memberId));
    const removed = draftClient(agent, scope, agent.memberId);
    const afterRemoval = await snapshotWorld(db);
    await expect(removed.read()).rejects.toMatchObject({ status: 404 });
    expect(await snapshotWorld(db)).toEqual(afterRemoval);
  });

  it('keeps the staged preview unmounted in the ordinary app and leaves payment gates unchanged in the synthetic composition', async () => {
    const { scope } = await seedOrder();
    const gates = { orders: false, manual: false, catalog: false, stock: false };
    const ordinary = createClientHarness(db, gates);
    const requestPath = `/api/workspaces/${scope.workspaceId}/orders/${scope.orderId}/invoice-draft`;
    const before = await snapshotWorld(db);
    const unmounted = await ordinary.app.request(requestPath, {
      method: 'POST',
      headers: {
        cookie: `${HARNESS_SESSION_COOKIE}=${agent.userId}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ expectedMemberId: agent.memberId }),
    });
    expect(unmounted.status).toBe(404);
    expect(await unmounted.text()).not.toContain(PRIVATE_CUSTOMER);

    // Mount the staged route only in this synthetic app. The other real route gates stay off.
    // Hono's matcher is built after the first request; use a fresh app for the staged test mount.
    harness = createClientHarness(db, gates);
    const { getSessionUser, findMembership } = createWorkspacesDependencies(db, readTestSession);
    harness.app.route(
      '/',
      createActorBoundInvoiceDraftRoutes({
        getSessionUser,
        findMembership,
        readOrder: (input) => getOrder(db, input),
      })
    );
    const member = harness.clientFor(agent);
    const detail = await getOrderDetail(member.client, scope);
    const preview = await expectReadOnlyDraft(agent, scope, detail);
    expect(preview.paymentStatus).toBe('unpaid');
    await expect(
      recordOrderPayment(
        member.client,
        scope,
        { amountMinor: PAYMENT_ADVANCE, method: 'upi' },
        'invoice-gated-payment'
      )
    ).rejects.toMatchObject({ status: 503 });
    await expect(confirmOrder(member.client, scope)).rejects.toMatchObject({ status: 503 });
    expect(await snapshotWorld(db)).toEqual(before);
  });

  it('retires the exact caller before dispatch and while a real successful server response is in flight', async () => {
    const { scope } = await seedOrder();
    const before = await snapshotWorld(db);
    const preRetired = draftClient(agent, scope, agent.memberId);
    preRetired.retire();
    await expect(preRetired.read()).rejects.toBeInstanceOf(InvoiceDraftAttemptRetiredError);
    expect(preRetired.observations).toEqual([]);

    const side = draftClient(agent, scope, agent.memberId);
    const held = side.holdNext();
    const inFlight = side.read();
    // Attach a rejection observer immediately so a failed underlying transport cannot be unhandled.
    const result = inFlight.catch((error: unknown) => error);
    await Promise.race([
      held.reached.promise,
      result.then(() => {
        throw new Error('Draft transport settled before the held response was reached.');
      }),
    ]);
    try {
      expect(side.observations).toHaveLength(1);
      expect(side.observations[0]).toMatchObject({
        status: 200,
        cacheControl: 'private, no-store',
      });
      side.retire();
    } finally {
      held.release.resolve();
    }
    expect(await result).toBeInstanceOf(InvoiceDraftAttemptRetiredError);
    expect(side.observations).toHaveLength(1);
    expect(await snapshotWorld(db)).toEqual(before);

    // A real 404 from the original actor must retain its status even if the opening has retired.
    // It must carry no private draft or response-body information.
    await db
      .update(workspaceMembers)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMembers.id, agent.memberId));
    const afterRemoval = await snapshotWorld(db);
    const denied = draftClient(agent, scope, agent.memberId);
    const heldDenial = denied.holdNext();
    const deniedResult = denied.read().catch((error: unknown) => error);
    await Promise.race([
      heldDenial.reached.promise,
      deniedResult.then(() => {
        throw new Error('Draft transport settled before the held denial was reached.');
      }),
    ]);
    try {
      expect(denied.observations).toHaveLength(1);
      expect(denied.observations[0]).toMatchObject({
        status: 404,
        cacheControl: 'private, no-store',
      });
      denied.retire();
    } finally {
      heldDenial.release.resolve();
    }
    const error = await deniedResult;
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 404, code: 'unknown_error' });
    expect(JSON.stringify(error)).not.toContain(PRIVATE_CUSTOMER);
    expect(JSON.stringify(error)).not.toContain(scope.orderId);
    expect(denied.observations).toHaveLength(1);
    expect(await snapshotWorld(db)).toEqual(afterRemoval);
  });
});
