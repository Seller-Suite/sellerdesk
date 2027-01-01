import { calculateOrderTotals, API_ERROR_CODES } from '@repo/contracts';
import {
  customers,
  inboxChannels,
  inboxContacts,
  inboxConversations,
  inboxMessages,
  inboxWebhookEvents,
  orderItems,
  orders,
  productVariants,
  stockMovements,
  workspaceMembers,
  type Database,
} from '@repo/database';
import { and, eq } from 'drizzle-orm';
import { Hono } from 'hono';

// Test-only reach into the client package's individual wrapper modules, the same documented exception as
// apiClientHarness.ts: apps/api must not depend on @repo/api-client, and the package index pulls in React.
import { createApiClient } from '../../../../packages/api-client/src/client';
import { createOrder } from '../../../../packages/api-client/src/createOrder';
import { getCustomerDirectoryDetail } from '../../../../packages/api-client/src/customerDirectory';
import { ApiError } from '../../../../packages/api-client/src/errors';
import { createIdempotencyKey } from '../../../../packages/api-client/src/idempotencyKeys';
import { listInboxConversations } from '../../../../packages/api-client/src/inboxConversations';
import { getOrderDetail } from '../../../../packages/api-client/src/orderDetail';
import { createApp } from '../../src/app';
import {
  getCustomerDirectoryDetail as readCustomerDirectoryDetail,
  listCustomerDirectory,
} from '../../src/modules/customers/directory';
import { createCustomerDirectoryRoutes } from '../../src/modules/customers/routes';
import { drainOne } from '../../src/modules/inbox/loops/webhookDrain';
import { createOutbound } from '../../src/modules/inbox/outbound';
import { createInboxRoutes } from '../../src/modules/inbox/routes';
import { createManualOrder } from '../../src/modules/orders/createOrder';
import { getOrder, listOrders } from '../../src/modules/orders/readOrders';
import { createOrderRoutes } from '../../src/modules/orders/routes';
import { createProductRoutes } from '../../src/modules/products/routes';
import { createWorkspaceRoutes } from '../../src/modules/workspaces/routes';
import { createWorkspacesDependencies } from '../../src/modules/workspaces/utils';
import { metaWebhook } from '../../src/webhooks/metaWebhook';
import { orderTenant } from '../utils/orderFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';
import { envelope, MESSAGE, PROVIDER, signed } from '../utils/webhookFixtures';

// P0-26: an order-first acceptance that starts at a signed SYNTHETIC inbound WhatsApp delivery and ends at the
// authoritative order read. The receiver persists a durable receipt, the drain projects it into a conversation, the
// real typed client reads that conversation and its linked customer as an authorized member, and the existing create
// endpoint places a chat-linked or manual order that the typed client reads back. Everything is synthetic and runs in
// process over a real Postgres: the only replaced part is the Better Auth cookie lookup, the provider is a
// signature-only verifier, and a fetch that throws proves no physical outbound HTTP happens.
// The repository has no runtime writer that links an inbox contact to a customer, so the existing linked-customer
// relation is seeded the way orderCreate.test.ts does (an explicit link by a member), labelled as a fixture below.
const SESSION_COOKIE = 'sd_test_session';
const BASE_URL = 'http://order-first-inbound-acceptance.test';
const SENDER_PHONE = '+919999999999';
const SECOND_SENDER = '918888888888';
const SHIPPING_ADDRESS = {
  recipientName: 'TEST-ONLY Recipient',
  phone: '+12025550100',
  line1: 'TEST-ONLY Address Line',
  city: 'TEST-ONLY City',
  state: 'TEST-ONLY State',
  postalCode: '999999',
  country: 'IN',
};

type Tenant = Awaited<ReturnType<typeof orderTenant>>;
type Actor = { userId: string } | null;

describe('order-first acceptance from a signed synthetic inbound delivery to the authoritative order read', () => {
  let test: TestDatabase;
  let db: Database;
  let blockedFetch: jest.SpyInstance;

  beforeAll(async () => {
    test = await createTestDatabase();
    db = test.db;
  });
  afterAll(async () => {
    await test?.dispose();
  });
  beforeEach(async () => {
    await test.truncateAll();
    // Any physical outbound HTTP fails closed: the in-process client never uses the global fetch.
    blockedFetch = jest.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('Physical outbound HTTP is blocked in this acceptance test');
    });
  });
  afterEach(() => {
    expect(blockedFetch).not.toHaveBeenCalled();
    blockedFetch.mockRestore();
  });

  /** Composes the production wiring for the routes this journey touches; only the manual create gate is chosen per call. */
  function compose(manualCreateEnabled: boolean) {
    const dependencies = createWorkspacesDependencies(db, async (headers: Headers) => {
      const match = (headers.get('cookie') ?? '')
        .split(';')
        .map((part) => part.trim())
        .find((part) => part.startsWith(`${SESSION_COOKIE}=`));
      const userId = match?.slice(SESSION_COOKIE.length + 1);
      return userId ? { id: userId, name: 'TEST-ONLY Member', role: 'user' } : null;
    });
    const { getSessionUser, findMembership } = dependencies;
    // Lifecycle, stock and catalog writes are not part of this journey; reaching one would be a test bug.
    const notMounted = async () => {
      throw new Error('Not used by this acceptance journey');
    };
    const app = createApp({
      corsOrigins: [],
      authHandler: new Hono() as never,
      webhookRoutes: metaWebhook({ db, provider: PROVIDER }),
      inboxRoutes: createInboxRoutes({
        db,
        outbound: createOutbound(false),
        getSessionUser,
        findMembership,
      }),
      workspaceRoutes: createWorkspaceRoutes({
        ...dependencies,
        writeGates: {
          orderCreateEnabled: true,
          manualOrderCreateEnabled: manualCreateEnabled,
          catalogWritesEnabled: false,
          stockAdjustEnabled: false,
        },
      }),
      productRoutes: createProductRoutes({
        db,
        getSessionUser,
        findMembership,
        createProduct: notMounted,
        adjustStock: notMounted,
        createEnabled: false,
        stockAdjustEnabled: false,
      }),
      customerDirectoryRoutes: createCustomerDirectoryRoutes({
        getSessionUser,
        findMembership,
        listCustomers: (request) => listCustomerDirectory(db, request),
        readCustomer: (request) => readCustomerDirectoryDetail(db, request),
      }),
      orderRoutes: createOrderRoutes({
        getSessionUser,
        findMembership,
        createOrder: (request) => createManualOrder(db, request),
        createEnabled: true,
        manualCreateEnabled,
        listOrders: (request) => listOrders(db, request),
        readOrder: (request) => getOrder(db, request),
        confirmOrder: notMounted,
        cancelOrder: notMounted,
        processOrder: notMounted,
        packOrder: notMounted,
        shipOrder: notMounted,
        deliverOrder: notMounted,
        unpackOrder: notMounted,
        returnOrderToOrigin: notMounted,
        requestReturn: notMounted,
        approveReturn: notMounted,
        rejectReturn: notMounted,
        receiveReturn: notMounted,
        closeReturn: notMounted,
        restockReturn: notMounted,
      }),
    });

    /** Builds a real @repo/api-client for one actor (or nobody) over an in-process fetch, recording the keys it sent. */
    function clientFor(actor: Actor) {
      const idempotencyKeys: (string | null)[] = [];
      let unauthorized = 0;
      const client = createApiClient(BASE_URL, {
        fetch: async (input, init) => {
          const request = new Request(input, init);
          idempotencyKeys.push(request.headers.get('idempotency-key'));
          return app.fetch(request);
        },
        auth: {
          usesBrowserCookies: false,
          getCookie: () => (actor ? `${SESSION_COOKIE}=${actor.userId}` : null),
          onUnauthorized: () => {
            unauthorized += 1;
          },
        },
      });
      return { client, idempotencyKeys, unauthorizedCalls: () => unauthorized };
    }

    return { app, clientFor };
  }

  /** Delivers one signed synthetic WhatsApp message to the channel's route and returns the receiver's status. */
  async function deliver(
    app: ReturnType<typeof compose>['app'],
    tenant: Tenant,
    message: object = MESSAGE
  ) {
    const [channel] = await db
      .select()
      .from(inboxChannels)
      .where(eq(inboxChannels.id, tenant.channelId));
    const response = await app.request(
      '/webhooks/meta/whatsapp',
      signed(envelope(channel!.providerIdentityRef, { messages: [message] }))
    );
    return response.status;
  }

  /** Runs the drain until no receipt is claimable, as the background loop would. */
  async function drainAll() {
    while (await drainOne(db));
  }

  /** Reads the inbound conversation id the projector created for a synthetic sender, straight from the database. */
  async function conversationOf(tenant: Tenant, phone: string) {
    const [row] = await db
      .select({ conversationId: inboxConversations.id, contactId: inboxContacts.id })
      .from(inboxConversations)
      .innerJoin(inboxContacts, eq(inboxContacts.id, inboxConversations.contactId))
      .where(
        and(
          eq(inboxConversations.workspaceId, tenant.workspaceId),
          eq(inboxContacts.phoneE164, phone)
        )
      );
    return row!;
  }

  /** FIXTURE: the existing explicit contact-to-customer link, written as orderCreate.test.ts writes it. */
  async function linkContactToCustomer(tenant: Tenant, contactId: string, customerId: string) {
    await db
      .update(inboxContacts)
      .set({
        customerId,
        customerLinkMethod: 'explicit',
        customerLinkedByMemberId: tenant.memberId,
        customerLinkedAt: new Date(),
      })
      .where(eq(inboxContacts.id, contactId));
  }

  /** Every row a refused or replayed create must leave unchanged. */
  async function orderWorld() {
    return {
      orders: await db.select().from(orders),
      items: await db.select().from(orderItems),
      movements: await db.select().from(stockMovements),
      customers: await db.select().from(customers),
    };
  }

  /** The body of one chat-linked or manual create for the seller's customer and variant. */
  function orderBody(tenant: Tenant, conversationId?: string, quantity = 2) {
    return {
      customerId: tenant.customerId,
      ...(conversationId ? { conversationId } : {}),
      lines: [{ variantId: tenant.variantId, quantity, discountMinor: 0 }],
      shippingMinor: 0,
      shippingAddress: SHIPPING_ADDRESS,
    };
  }

  /** Runs a call that must be refused and returns the ApiError after checking its status and code. */
  async function expectRefused(work: Promise<unknown>, status: number, code: string) {
    const error = await work.then(
      () => null,
      (thrown: unknown) => thrown
    );
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status, code });
    return error as ApiError;
  }

  /** Seeds a seller and a rival, receives one signed delivery, and drains it into a conversation for the seller. */
  async function receiveSellerConversation() {
    const seller = await orderTenant(db);
    const rival = await orderTenant(db);
    const open = compose(true);
    expect(await deliver(open.app, seller)).toBe(200);
    await drainAll();
    const { conversationId, contactId } = await conversationOf(seller, SENDER_PHONE);
    return { seller, rival, conversationId, contactId };
  }

  it('carries a signed delivery into a chat-linked order that replays by key, conflicts on a changed body and reads back authoritatively', async () => {
    const seller = await orderTenant(db);
    const open = compose(true);

    // The signed receipt is durable before any projection, and a redelivery adds no second receipt.
    expect(await deliver(open.app, seller)).toBe(200);
    expect(await deliver(open.app, seller)).toBe(200);
    const receiptsBefore = await db.select().from(inboxWebhookEvents);
    expect(receiptsBefore).toHaveLength(1);
    expect(receiptsBefore[0]).toMatchObject({ status: 'pending', workspaceId: seller.workspaceId });
    expect(await db.select().from(inboxMessages)).toHaveLength(0);
    const member = open.clientFor(seller);
    expect(
      (await listInboxConversations(member.client, seller.workspaceId, {})).items
    ).toHaveLength(0);

    await drainAll();
    const receiptsAfter = await db.select().from(inboxWebhookEvents);
    expect(receiptsAfter).toHaveLength(1);
    expect(receiptsAfter[0]).toMatchObject({ status: 'done' });
    expect(await db.select().from(inboxMessages)).toHaveLength(1);

    // The typed read sees one unread conversation for the seller's own channel and no linked customer yet.
    const firstPage = await listInboxConversations(member.client, seller.workspaceId, {});
    expect(firstPage.items).toHaveLength(1);
    const [conversation] = firstPage.items;
    expect(conversation).toMatchObject({
      channelId: seller.channelId,
      channelType: 'whatsapp',
      unreadCount: 1,
      lastMessagePreview: 'Hello',
      customer: null,
      contact: { phone: SENDER_PHONE },
    });
    const conversationId = conversation!.id;
    const { contactId } = await conversationOf(seller, SENDER_PHONE);

    // FIXTURE link, then the typed conversation and customer reads both show the relation.
    await linkContactToCustomer(seller, contactId, seller.customerId);
    const linkedPage = await listInboxConversations(member.client, seller.workspaceId, {});
    expect(linkedPage.items[0]!.customer).toEqual({
      id: seller.customerId,
      displayName: 'Synthetic Customer',
    });
    const profileBefore = await getCustomerDirectoryDetail(
      member.client,
      seller.workspaceId,
      seller.customerId
    );
    expect(profileBefore).toMatchObject({
      customerId: seller.customerId,
      channels: ['whatsapp'],
      orders: { totalOrders: 0, totalSpentMinor: 0, recent: [] },
    });

    // The chat-linked create waits for the server: 201, server-priced, linked, unpaid and with no stock reserved.
    const key = createIdempotencyKey();
    const placed = await createOrder(
      member.client,
      seller.workspaceId,
      orderBody(seller, conversationId),
      { idempotencyKey: key }
    );
    expect(placed.replayed).toBe(false);
    const expectedTotals = calculateOrderTotals(
      [{ unitPriceMinor: 10_000, quantity: 2, discountMinor: 0, taxBasisPoints: 500 }],
      0
    );
    expect(placed.order).toMatchObject({
      customerId: seller.customerId,
      conversationId,
      status: 'new',
      paymentStatus: 'unpaid',
      totals: expect.objectContaining({
        subtotalMinor: 20_000,
        totalMinor: expectedTotals.totalMinor,
      }),
    });
    expect(placed.order.items).toHaveLength(1);
    expect(member.idempotencyKeys).toContain(key);
    const [variant] = await db
      .select()
      .from(productVariants)
      .where(eq(productVariants.id, seller.variantId));
    expect(variant!.onHand).toBe(10);
    expect(await db.select().from(stockMovements)).toHaveLength(0);

    // The authoritative read is the same order, and the customer read now lists it.
    const detail = await getOrderDetail(member.client, {
      workspaceId: seller.workspaceId,
      orderId: placed.order.id,
    });
    expect(detail).toMatchObject({
      id: placed.order.id,
      version: placed.order.version,
      orderNumber: placed.order.orderNumber,
      conversationId,
      customerId: seller.customerId,
      status: 'new',
      paymentStatus: 'unpaid',
    });
    const profileAfter = await getCustomerDirectoryDetail(
      member.client,
      seller.workspaceId,
      seller.customerId
    );
    expect(profileAfter.orders).toMatchObject({
      totalOrders: 1,
      totalSpentMinor: expectedTotals.totalMinor,
      recent: [{ orderId: placed.order.id, totalMinor: expectedTotals.totalMinor }],
    });

    // The expected key replays the first order; a changed body under the same key is a conflict that writes nothing.
    const worldAfterCreate = await orderWorld();
    const replay = await createOrder(
      member.client,
      seller.workspaceId,
      orderBody(seller, conversationId),
      { idempotencyKey: key }
    );
    expect(replay).toEqual({ order: placed.order, replayed: true });
    await expectRefused(
      createOrder(member.client, seller.workspaceId, orderBody(seller, conversationId, 3), {
        idempotencyKey: key,
      }),
      409,
      API_ERROR_CODES.IDEMPOTENCY_CONFLICT
    );
    expect(await orderWorld()).toEqual(worldAfterCreate);
    expect(worldAfterCreate.orders).toHaveLength(1);

    // A redelivery and a genuinely new message after the order change neither the link, the order nor the customer count.
    expect(await deliver(open.app, seller)).toBe(200);
    expect(await deliver(open.app, seller, { ...MESSAGE, id: 'incoming-2' })).toBe(200);
    await drainAll();
    expect(await db.select().from(inboxWebhookEvents)).toHaveLength(2);
    expect(await db.select().from(inboxMessages)).toHaveLength(2);
    const afterMore = await listInboxConversations(member.client, seller.workspaceId, {});
    expect(afterMore.items).toHaveLength(1);
    expect(afterMore.items[0]).toMatchObject({
      id: conversationId,
      unreadCount: 2,
      customer: { id: seller.customerId },
    });
    expect(await orderWorld()).toEqual(worldAfterCreate);
    expect(
      await getOrderDetail(member.client, {
        workspaceId: seller.workspaceId,
        orderId: placed.order.id,
      })
    ).toEqual(detail);

    // The same endpoint also places a manual order for that customer with no conversation link.
    const manual = await createOrder(member.client, seller.workspaceId, orderBody(seller), {
      idempotencyKey: createIdempotencyKey(),
    });
    expect(manual.order).toMatchObject({
      customerId: seller.customerId,
      conversationId: null,
      status: 'new',
    });
    expect(manual.order.id).not.toBe(placed.order.id);
    expect(manual.order.orderNumber).not.toBe(placed.order.orderNumber);
    expect(member.unauthorizedCalls()).toBe(0);
    expect(JSON.stringify([firstPage, afterMore, profileAfter, detail])).not.toMatch(
      /canary|alias|incoming-2|providerMessageId|access_token|from_user_id/
    );
  });

  it('refuses without writing while the manual gate is closed, the contact is unlinked or another customer, or the caller is another tenant or has no session', async () => {
    const { seller, rival, conversationId, contactId } = await receiveSellerConversation();
    const closed = compose(false);
    const open = compose(true);
    const asSeller = open.clientFor(seller);
    const world = await orderWorld();

    // Closed manual gate: even a chat-linked create answers 503 before anything is written; reads stay open.
    const closedSeller = closed.clientFor(seller);
    await expectRefused(
      createOrder(closedSeller.client, seller.workspaceId, orderBody(seller, conversationId), {
        idempotencyKey: createIdempotencyKey(),
      }),
      503,
      API_ERROR_CODES.SERVICE_UNAVAILABLE
    );
    expect(
      (await listInboxConversations(closedSeller.client, seller.workspaceId, {})).items
    ).toHaveLength(1);
    expect(await orderWorld()).toEqual(world);

    // Unlinked: a customer whose phone equals the sender's is never matched implicitly, so the create is refused.
    await db
      .update(customers)
      .set({ phoneE164: SENDER_PHONE })
      .where(eq(customers.id, seller.customerId));
    const refusedUnlinked = await expectRefused(
      createOrder(asSeller.client, seller.workspaceId, orderBody(seller, conversationId), {
        idempotencyKey: createIdempotencyKey(),
      }),
      422,
      API_ERROR_CODES.VALIDATION_FAILED
    );
    expect(refusedUnlinked.fields).toHaveProperty('conversationId');
    const [contact] = await db.select().from(inboxContacts).where(eq(inboxContacts.id, contactId));
    expect(contact!.customerId).toBeNull();
    expect(
      (await listInboxConversations(asSeller.client, seller.workspaceId, {})).items[0]!.customer
    ).toBeNull();

    // Linked to one customer: a different customer in the same workspace cannot claim the conversation.
    await linkContactToCustomer(seller, contactId, seller.customerId);
    const [decoy] = await db
      .insert(customers)
      .values({ workspaceId: seller.workspaceId, displayName: 'Decoy Customer' })
      .returning();
    const refusedMismatch = await expectRefused(
      createOrder(
        asSeller.client,
        seller.workspaceId,
        { ...orderBody(seller, conversationId), customerId: decoy!.id },
        { idempotencyKey: createIdempotencyKey() }
      ),
      422,
      API_ERROR_CODES.VALIDATION_FAILED
    );
    expect(refusedMismatch.fields).toHaveProperty('conversationId');

    // A second sender (its own phone and provider user id) is a separate, unlinked conversation: nothing is merged implicitly.
    expect(
      await deliver(open.app, seller, {
        ...MESSAGE,
        id: 'second-sender',
        from: SECOND_SENDER,
        from_user_id: 'alias-2',
      })
    ).toBe(200);
    await drainAll();
    const second = await conversationOf(seller, `+${SECOND_SENDER}`);
    expect(second.conversationId).not.toBe(conversationId);
    await expectRefused(
      createOrder(asSeller.client, seller.workspaceId, orderBody(seller, second.conversationId), {
        idempotencyKey: createIdempotencyKey(),
      }),
      422,
      API_ERROR_CODES.VALIDATION_FAILED
    );

    // Another tenant learns nothing and cannot write against the seller's conversation or customer.
    const asRival = open.clientFor(rival);
    await expectRefused(
      listInboxConversations(asRival.client, seller.workspaceId, {}),
      404,
      API_ERROR_CODES.WORKSPACE_NOT_FOUND
    );
    await expectRefused(
      createOrder(asRival.client, seller.workspaceId, orderBody(seller, conversationId), {
        idempotencyKey: createIdempotencyKey(),
      }),
      404,
      API_ERROR_CODES.WORKSPACE_NOT_FOUND
    );
    await expectRefused(
      getCustomerDirectoryDetail(asRival.client, seller.workspaceId, seller.customerId),
      404,
      API_ERROR_CODES.WORKSPACE_NOT_FOUND
    );
    await expectRefused(
      createOrder(asRival.client, rival.workspaceId, orderBody(rival, conversationId), {
        idempotencyKey: createIdempotencyKey(),
      }),
      422,
      API_ERROR_CODES.VALIDATION_FAILED
    );
    await expectRefused(
      createOrder(
        asRival.client,
        rival.workspaceId,
        { ...orderBody(rival, conversationId), customerId: seller.customerId },
        { idempotencyKey: createIdempotencyKey() }
      ),
      422,
      API_ERROR_CODES.VALIDATION_FAILED
    );

    // No session: every read and write is a 401 and the client reports the unauthorized calls.
    const nobody = open.clientFor(null);
    await expectRefused(
      listInboxConversations(nobody.client, seller.workspaceId, {}),
      401,
      API_ERROR_CODES.UNAUTHORIZED
    );
    await expectRefused(
      createOrder(nobody.client, seller.workspaceId, orderBody(seller, conversationId), {
        idempotencyKey: createIdempotencyKey(),
      }),
      401,
      API_ERROR_CODES.UNAUTHORIZED
    );
    expect(nobody.unauthorizedCalls()).toBe(2);

    const finalWorld = await orderWorld();
    expect(finalWorld.orders).toHaveLength(0);
    expect(finalWorld.items).toHaveLength(0);
    expect(finalWorld.movements).toEqual(world.movements);
  });

  it('stops serving reads and creates the moment the acting membership ends', async () => {
    const { seller, conversationId, contactId } = await receiveSellerConversation();
    await linkContactToCustomer(seller, contactId, seller.customerId);
    const open = compose(true);
    const member = open.clientFor(seller);
    const placed = await createOrder(
      member.client,
      seller.workspaceId,
      orderBody(seller, conversationId),
      { idempotencyKey: createIdempotencyKey() }
    );
    expect(
      (await listInboxConversations(member.client, seller.workspaceId, {})).items
    ).toHaveLength(1);

    await db
      .update(workspaceMembers)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMembers.id, seller.memberId));

    await expectRefused(
      listInboxConversations(member.client, seller.workspaceId, {}),
      404,
      API_ERROR_CODES.WORKSPACE_NOT_FOUND
    );
    await expectRefused(
      getOrderDetail(member.client, { workspaceId: seller.workspaceId, orderId: placed.order.id }),
      404,
      API_ERROR_CODES.WORKSPACE_NOT_FOUND
    );
    await expectRefused(
      createOrder(member.client, seller.workspaceId, orderBody(seller, conversationId, 5), {
        idempotencyKey: createIdempotencyKey(),
      }),
      404,
      API_ERROR_CODES.WORKSPACE_NOT_FOUND
    );
    const rows = await db
      .select({ id: orders.id })
      .from(orders)
      .where(eq(orders.workspaceId, seller.workspaceId));
    expect(rows).toEqual([{ id: placed.order.id }]);
  });
});
