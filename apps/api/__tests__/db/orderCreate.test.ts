import { randomUUID } from 'node:crypto';

import {
  WorkspaceRole,
  WorkspaceStatus,
  derivePaymentStatus,
  permissionsForRole,
  type CreateManualOrderInput,
} from '@repo/contracts';
import {
  inboxContacts,
  inboxConversations,
  orderCounters,
  orderItems,
  orderPaymentEntries,
  orders,
  productVariants,
  products,
  stockMovements,
  workspaces,
  workspaceMembers,
  customers,
  type Database,
} from '@repo/database';
import { eq, sql } from 'drizzle-orm';
import { Hono } from 'hono';

import { receive } from '../../src/modules/inbox/messages';
import { cancelOrder } from '../../src/modules/orders/cancelOrder';
import { confirmOrder } from '../../src/modules/orders/confirmOrder';
import { createManualOrder } from '../../src/modules/orders/createOrder';
import { OrderRequestError } from '../../src/modules/orders/errors';
import { getOrder, listOrders } from '../../src/modules/orders/readOrders';
import { createOrderRoutes } from '../../src/modules/orders/routes';
import type { CreateOrderRequest } from '../../src/modules/orders/types';
import { orderTenant, type OrderTenant } from '../utils/orderFixtures';
import { addCatalogMember } from '../utils/productFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';
import { UNUSED_FULFILMENT_STEPS } from '../utils/fulfilmentRouteStubs';
import { holdTransaction, waitForBlockedSessions } from '../utils/transactionHolders';

const AGENT = permissionsForRole(WorkspaceRole.AGENT);
const ADMIN = permissionsForRole(WorkspaceRole.ADMIN);

const ADDRESS = {
  recipientName: 'TEST-ONLY Recipient',
  phone: '+12025550100',
  line1: 'TEST-ONLY Address Line',
  city: 'TEST-ONLY City',
  state: 'TEST-ONLY State',
  postalCode: '999999',
  country: 'IN',
};

describe('manual order creation (real Postgres)', () => {
  let test: TestDatabase;
  let db: Database;
  let tenant: OrderTenant;
  let other: OrderTenant;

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
    other = await orderTenant(db);
  });

  /** A valid request body for the tenant, with overrides. */
  function body(overrides: Partial<CreateManualOrderInput> = {}): CreateManualOrderInput {
    return {
      customerId: tenant.customerId,
      lines: [{ variantId: tenant.variantId, quantity: 2, discountMinor: 0 }],
      shippingMinor: 0,
      shippingAddress: ADDRESS,
      ...overrides,
    };
  }

  /** A create request as the route would build it for the tenant's agent. */
  function request(
    overrides: Partial<CreateOrderRequest> = {},
    key = 'key-' + randomUUID()
  ): CreateOrderRequest {
    return {
      userId: tenant.userId,
      workspaceId: tenant.workspaceId,
      memberId: tenant.memberId,
      permissions: AGENT,
      idempotencyKey: key,
      input: body(),
      ...overrides,
    };
  }

  /** Set the synthetic actor's stored role; route claims do not confer a promotion. */
  async function setRole(role: WorkspaceRole) {
    await db.update(workspaceMembers).set({ role }).where(eq(workspaceMembers.id, tenant.memberId));
  }

  /** The field messages of a refused request, or its kind. */
  async function refusal(promise: Promise<unknown>) {
    try {
      await promise;
    } catch (error) {
      if (error instanceof OrderRequestError) {
        return { kind: error.kind, fields: error.fields };
      }
      throw error;
    }
    throw new Error('expected the request to be refused');
  }

  /** Counts stored orders for a workspace. */
  async function orderCount(workspaceId = tenant.workspaceId) {
    return (await db.select().from(orders).where(eq(orders.workspaceId, workspaceId))).length;
  }

  /** Links a synthetic inbound conversation to the customer and returns its id. */
  async function linkedConversation(customerId: string, workspace = tenant) {
    const receipt = await receive(workspace.workspaceId, db, {
      channelId: workspace.channelId,
      providerMessageId: randomUUID(),
      kind: 'text',
      origin: 'customer',
      content: 'Hello',
      identityRef: '9199' + Math.floor(Math.random() * 1e8),
      providerCreatedAt: new Date(Date.now() - 1000),
    });
    if (receipt.status !== 'inserted') throw new Error('Fixture failed');
    const [conversation] = await db
      .select({ contactId: inboxConversations.contactId })
      .from(inboxConversations)
      .where(eq(inboxConversations.id, receipt.conversationId));
    await db
      .update(inboxContacts)
      .set({
        customerId,
        customerLinkMethod: 'explicit',
        customerLinkedByMemberId: workspace.memberId,
        customerLinkedAt: new Date(),
      })
      .where(eq(inboxContacts.id, conversation!.contactId));
    return receipt.conversationId;
  }

  describe('the created order', () => {
    it('is new, unfulfilled and unpaid, priced and taxed by the server, with no stock reserved', async () => {
      const { order, replayed } = await createManualOrder(
        db,
        request({ input: body({ shippingMinor: 5_000, notes: 'Gift wrap' }) })
      );
      expect(replayed).toBe(false);
      expect(order).toMatchObject({
        orderNumber: 'ORD-000001',
        customerId: tenant.customerId,
        conversationId: null,
        currency: 'INR',
        status: 'new',
        paymentStatus: 'unpaid',
        fulfilmentStatus: 'unfulfilled',
        returnStatus: 'none',
        notes: 'Gift wrap',
        totals: {
          subtotalMinor: 20_000,
          discountMinor: 0,
          taxMinor: 1_000,
          shippingMinor: 5_000,
          totalMinor: 26_000,
        },
      });
      expect(order.items).toHaveLength(1);
      expect(order.items[0]).toMatchObject({
        variantId: tenant.variantId,
        productName: 'Cotton kurta',
        variantLabel: 'M / Blue',
        quantity: 2,
        unitPriceMinor: 10_000,
        taxBasisPoints: 500,
        grossMinor: 20_000,
        taxMinor: 1_000,
        totalMinor: 21_000,
      });
      const [variant] = await db
        .select()
        .from(productVariants)
        .where(eq(productVariants.id, tenant.variantId));
      expect(variant).toMatchObject({ onHand: 10, reserved: 0 });
      expect(await db.select().from(stockMovements)).toHaveLength(0);
    });

    it('stores a server-side cost snapshot and the actor but never returns them', async () => {
      await db
        .update(productVariants)
        .set({ purchasePriceMinor: 6_000 })
        .where(eq(productVariants.id, tenant.variantId));
      const { order } = await createManualOrder(db, request());
      const json = JSON.stringify(order);
      for (const hidden of [
        'workspaceId',
        'createdByMemberId',
        'idempotencyKey',
        'requestHash',
        'internalNote',
        'purchasePriceMinor',
        tenant.workspaceId,
        tenant.memberId,
      ]) {
        expect(json).not.toContain(hidden);
      }
      const [stored] = await db.select().from(orders).where(eq(orders.id, order.id));
      expect(stored).toMatchObject({
        createdByMemberId: tenant.memberId,
        workspaceId: tenant.workspaceId,
      });
      expect(stored?.requestHash).toMatch(/^[0-9a-f]{64}$/);
      const [item] = await db.select().from(orderItems).where(eq(orderItems.orderId, order.id));
      expect(item?.purchasePriceMinor).toBe(6_000);
    });

    it('seals the line count and attributes the order to the acting member', async () => {
      const { order } = await createManualOrder(
        db,
        request({
          input: body({
            lines: [
              { variantId: tenant.variantId, quantity: 1, discountMinor: 0 },
              { variantId: tenant.variantId, quantity: 3, discountMinor: 0 },
            ],
          }),
        })
      );
      const [stored] = await db.select().from(orders).where(eq(orders.id, order.id));
      const items = await db.select().from(orderItems).where(eq(orderItems.orderId, order.id));
      expect(items).toHaveLength(2);
      expect(stored).toMatchObject({ lineCount: 2, createdByMemberId: tenant.memberId });
      expect(order.items.map((item) => item.quantity)).toEqual([1, 3]);
    });

    it('stores the contract payment status for an empty ledger: unpaid, or paid at a zero total', async () => {
      const { order: unpaid } = await createManualOrder(db, request());
      expect(unpaid.paymentStatus).toBe(derivePaymentStatus(unpaid.totals.totalMinor, []));
      expect(unpaid.paymentStatus).toBe('unpaid');

      await setRole(WorkspaceRole.ADMIN);
      const free = await createManualOrder(
        db,
        request({
          permissions: ADMIN,
          input: body({
            lines: [{ variantId: tenant.variantId, quantity: 1, discountMinor: 10_000 }],
          }),
        })
      );
      expect(free.order.totals.totalMinor).toBe(0);
      expect(free.order.paymentStatus).toBe('paid');
      const [stored] = await db.select().from(orders).where(eq(orders.id, free.order.id));
      expect(stored).toMatchObject({ totalMinor: 0, paymentStatus: 'paid', lineCount: 1 });
      expect(await db.select().from(orderPaymentEntries)).toHaveLength(0);
    });

    it('snapshots the catalog so later edits never rewrite the order', async () => {
      const { order } = await createManualOrder(db, request());
      await db
        .update(productVariants)
        .set({ salePriceMinor: 99_999 })
        .where(eq(productVariants.id, tenant.variantId));
      await db.update(products).set({ name: 'Renamed' }).where(eq(products.id, tenant.productId));
      const replay = await createManualOrder(db, request({ idempotencyKey: 'again' }));
      expect(replay.order.items[0]?.unitPriceMinor).toBe(99_999);
      const [item] = await db.select().from(orderItems).where(eq(orderItems.orderId, order.id));
      expect(item).toMatchObject({ unitPriceMinor: 10_000, productName: 'Cotton kurta' });
    });

    it('uses the workspace currency and refuses one the launch allowlist does not support', async () => {
      const [first] = [await createManualOrder(db, request({ input: body({ currency: 'INR' }) }))];
      expect(first.order.currency).toBe('INR');
      await db
        .update(workspaces)
        .set({ currency: 'USD' })
        .where(eq(workspaces.id, tenant.workspaceId));
      expect(await refusal(createManualOrder(db, request()))).toMatchObject({
        kind: 'validation_failed',
        fields: { currency: expect.any(String) },
      });
      expect(await orderCount()).toBe(1);
    });

    it('refuses a discount above the line amount', async () => {
      await setRole(WorkspaceRole.ADMIN);
      const result = await refusal(
        createManualOrder(
          db,
          request({
            permissions: ADMIN,
            input: body({
              lines: [{ variantId: tenant.variantId, quantity: 1, discountMinor: 10_001 }],
            }),
          })
        )
      );
      expect(result).toMatchObject({
        kind: 'validation_failed',
        fields: { 'lines.0': expect.any(String) },
      });
    });

    it('refuses totals above the supported range', async () => {
      await db
        .update(productVariants)
        .set({ salePriceMinor: 1_000_000_000, taxBasisPoints: 0 })
        .where(eq(productVariants.id, tenant.variantId));
      const lines = [
        { variantId: tenant.variantId, quantity: 1, discountMinor: 0 },
        { variantId: tenant.variantId, quantity: 1, discountMinor: 0 },
        { variantId: tenant.variantId, quantity: 1, discountMinor: 0 },
      ];
      expect(
        await refusal(createManualOrder(db, request({ input: body({ lines }) })))
      ).toMatchObject({
        kind: 'validation_failed',
        fields: { totals: expect.any(String) },
      });
    });
  });

  describe('tenant ownership', () => {
    it('fails closed on another workspace’s, unknown or erased customer', async () => {
      for (const customerId of [other.customerId, randomUUID()]) {
        expect(
          await refusal(createManualOrder(db, request({ input: body({ customerId }) })))
        ).toMatchObject({ kind: 'validation_failed', fields: { customerId: expect.any(String) } });
      }
      await db
        .update(customers)
        .set({ erasedAt: new Date() })
        .where(eq(customers.id, tenant.customerId));
      expect(await refusal(createManualOrder(db, request()))).toMatchObject({
        kind: 'validation_failed',
        fields: { customerId: expect.any(String) },
      });
      expect(await orderCount()).toBe(0);
    });

    it('fails closed on another workspace’s, unknown, archived or archived-product variants', async () => {
      const line = (variantId: string) => ({ variantId, quantity: 1, discountMinor: 0 });
      const cases = [other.variantId, randomUUID()];
      for (const variantId of cases) {
        expect(
          await refusal(
            createManualOrder(db, request({ input: body({ lines: [line(variantId)] }) }))
          )
        ).toMatchObject({
          kind: 'validation_failed',
          fields: { 'lines.0.variantId': expect.any(String) },
        });
      }
      await db
        .update(productVariants)
        .set({ status: 'archived' })
        .where(eq(productVariants.id, tenant.variantId));
      expect(await refusal(createManualOrder(db, request()))).toMatchObject({
        kind: 'validation_failed',
      });
      await db
        .update(productVariants)
        .set({ status: 'active' })
        .where(eq(productVariants.id, tenant.variantId));
      await db
        .update(products)
        .set({ status: 'archived' })
        .where(eq(products.id, tenant.productId));
      expect(await refusal(createManualOrder(db, request()))).toMatchObject({
        kind: 'validation_failed',
      });
      expect(await orderCount()).toBe(0);
    });

    it('links only a conversation of this workspace that belongs to this customer', async () => {
      const own = await linkedConversation(tenant.customerId);
      const created = await createManualOrder(
        db,
        request({ input: body({ conversationId: own }) })
      );
      expect(created.order.conversationId).toBe(own);

      const [stranger] = await db
        .insert(customers)
        .values({ workspaceId: tenant.workspaceId, displayName: 'TEST-ONLY Other Customer' })
        .returning();
      const strangers = await linkedConversation(stranger!.id);
      const foreign = await linkedConversation(other.customerId, other);
      const unlinkedReceipt = await receive(tenant.workspaceId, db, {
        channelId: tenant.channelId,
        providerMessageId: randomUUID(),
        kind: 'text',
        origin: 'customer',
        content: 'Hi',
        identityRef: '12025550101',
        providerCreatedAt: new Date(Date.now() - 1000),
      });
      if (unlinkedReceipt.status !== 'inserted') throw new Error('Fixture failed');
      for (const conversationId of [
        strangers,
        foreign,
        unlinkedReceipt.conversationId,
        randomUUID(),
      ]) {
        expect(
          await refusal(createManualOrder(db, request({ input: body({ conversationId }) })))
        ).toMatchObject({
          kind: 'validation_failed',
          fields: { conversationId: expect.any(String) },
        });
      }
      expect(await orderCount()).toBe(1);
    });

    it('needs inbox access to link a conversation', async () => {
      const own = await linkedConversation(tenant.customerId);
      const withoutInbox = AGENT.filter((permission) => permission !== 'inbox.read');
      expect(
        await refusal(
          createManualOrder(
            db,
            request({ permissions: withoutInbox, input: body({ conversationId: own }) })
          )
        )
      ).toMatchObject({ kind: 'forbidden' });
    });

    it('is workspace-scoped: the same key in two workspaces makes two orders', async () => {
      const key = 'shared-key';
      const first = await createManualOrder(db, request({}, key));
      const second = await createManualOrder(db, {
        userId: other.userId,
        workspaceId: other.workspaceId,
        memberId: other.memberId,
        permissions: AGENT,
        idempotencyKey: key,
        input: {
          ...body(),
          customerId: other.customerId,
          lines: [{ variantId: other.variantId, quantity: 1, discountMinor: 0 }],
        },
      });
      expect(first.replayed).toBe(false);
      expect(second.replayed).toBe(false);
      expect(first.order.orderNumber).toBe('ORD-000001');
      expect(second.order.orderNumber).toBe('ORD-000001');
    });
  });

  describe('transactional create authorization', () => {
    it('rejects mismatched, foreign and missing actor identity before a replay or fresh write', async () => {
      await createManualOrder(db, request({}, 'actor-replay'));
      for (const invalid of [
        { userId: other.userId },
        { memberId: other.memberId, userId: other.userId },
        { userId: randomUUID() },
        { userId: 'bad' },
        { permissions: [] },
      ]) {
        for (const key of ['actor-replay', 'actor-fresh']) {
          expect(await refusal(createManualOrder(db, request(invalid, key)))).toMatchObject({
            kind: 'forbidden',
          });
        }
      }
      expect(await orderCount()).toBe(1);
      expect(await db.select().from(orderCounters)).toMatchObject([{ nextSequence: 2 }]);
    });

    it('rejects removed memberships and deleting workspaces before replay or write', async () => {
      await createManualOrder(db, request({}, 'active-created'));
      await db
        .update(workspaceMembers)
        .set({ removedAt: new Date() })
        .where(eq(workspaceMembers.id, tenant.memberId));
      for (const key of ['active-created', 'fresh']) {
        expect(await refusal(createManualOrder(db, request({}, key)))).toMatchObject({
          kind: 'forbidden',
        });
      }
      await db
        .update(workspaceMembers)
        .set({ removedAt: null })
        .where(eq(workspaceMembers.id, tenant.memberId));
      await db
        .update(workspaces)
        .set({ status: WorkspaceStatus.DELETING })
        .where(eq(workspaces.id, tenant.workspaceId));
      for (const key of ['active-created', 'fresh']) {
        expect(await refusal(createManualOrder(db, request({}, key)))).toMatchObject({
          kind: 'forbidden',
        });
      }
      expect(await orderCount()).toBe(1);
    });

    it('re-checks the stored role against stale or excessive claims; no new privileged price on a demoted role', async () => {
      await setRole(WorkspaceRole.ADMIN);
      const first = await createManualOrder(db, request({}, 'before-demotion'));
      await setRole(WorkspaceRole.AGENT);
      for (const lines of [
        [{ variantId: tenant.variantId, quantity: 1, unitPriceMinor: 9000, discountMinor: 0 }],
        [{ variantId: tenant.variantId, quantity: 1, discountMinor: 1 }],
      ]) {
        expect(
          await refusal(
            createManualOrder(db, request({ permissions: ADMIN, input: body({ lines }) }))
          )
        ).toMatchObject({ kind: 'forbidden' });
      }
      // Demotion doesn't revoke orders.create; an authorized exact replay doesn't reprice or write.
      expect(
        await createManualOrder(db, request({ permissions: ADMIN }, 'before-demotion'))
      ).toEqual({
        ...first,
        replayed: true,
      });
      await setRole(WorkspaceRole.ADMIN);
      expect(
        await refusal(
          createManualOrder(
            db,
            request({
              permissions: AGENT,
              input: body({
                lines: [{ variantId: tenant.variantId, quantity: 1, discountMinor: 1 }],
              }),
            })
          )
        )
      ).toMatchObject({ kind: 'forbidden' });
      expect(await orderCount()).toBe(1);
    });

    it('waits for an in-flight membership removal before answering an idempotent replay', async () => {
      await createManualOrder(db, request({}, 'concurrent-replay'));
      const removal = holdTransaction(db, async (tx) => {
        await tx
          .update(workspaceMembers)
          .set({ removedAt: new Date() })
          .where(eq(workspaceMembers.id, tenant.memberId));
      });
      try {
        await removal.ready;
        const pending = refusal(createManualOrder(db, request({}, 'concurrent-replay')));
        await waitForBlockedSessions(db, 1);
        removal.release();
        await removal.finished;
        expect(await pending).toMatchObject({ kind: 'forbidden' });
      } finally {
        removal.release();
        await removal.finished.catch(() => undefined);
      }
      expect(await orderCount()).toBe(1);
    });

    it('waits for a concurrent customer erasure before returning a stored personal snapshot', async () => {
      await createManualOrder(db, request({}, 'concurrent-erasure'));
      const erasure = holdTransaction(db, async (tx) => {
        await tx
          .update(customers)
          .set({ erasedAt: new Date() })
          .where(eq(customers.id, tenant.customerId));
      });
      try {
        await erasure.ready;
        const pending = refusal(createManualOrder(db, request({}, 'concurrent-erasure')));
        await waitForBlockedSessions(db, 1);
        erasure.release();
        await erasure.finished;
        expect(await pending).toMatchObject({
          kind: 'validation_failed',
          fields: { customerId: expect.any(String) },
        });
      } finally {
        erasure.release();
        await erasure.finished.catch(() => undefined);
      }
      expect(await orderCount()).toBe(1);
    });

    it('does not replay an order snapshot after the linked customer is erased', async () => {
      await createManualOrder(db, request({}, 'personal-snapshot'));
      await db
        .update(customers)
        .set({ erasedAt: new Date() })
        .where(eq(customers.id, tenant.customerId));
      const result = await refusal(createManualOrder(db, request({}, 'personal-snapshot')));
      expect(result).toMatchObject({
        kind: 'validation_failed',
        fields: { customerId: expect.any(String) },
      });
      expect(JSON.stringify(result)).not.toContain(ADDRESS.phone);
      expect(await orderCount()).toBe(1);
    });
  });

  describe('price override', () => {
    const override = (unitPriceMinor: number) =>
      body({
        lines: [{ variantId: tenant.variantId, quantity: 1, unitPriceMinor, discountMinor: 0 }],
      });

    it('needs the override permission for any discount, so a zero-price sale cannot bypass it', async () => {
      const discounted = (discountMinor: number) =>
        body({ lines: [{ variantId: tenant.variantId, quantity: 1, discountMinor }] });
      expect(
        await refusal(createManualOrder(db, request({ input: discounted(10_000) })))
      ).toMatchObject({ kind: 'forbidden' });
      expect(await refusal(createManualOrder(db, request({ input: discounted(1) })))).toMatchObject(
        { kind: 'forbidden' }
      );
      expect(await orderCount()).toBe(0);
      await setRole(WorkspaceRole.ADMIN);
      const free = await createManualOrder(
        db,
        request({ permissions: ADMIN, input: discounted(10_000) })
      );
      expect(free.order.totals).toMatchObject({ discountMinor: 10_000, totalMinor: 0 });
    });

    it('needs the override permission only when the price differs from the catalog', async () => {
      expect(
        await refusal(createManualOrder(db, request({ input: override(9_000) })))
      ).toMatchObject({ kind: 'forbidden' });
      expect(await orderCount()).toBe(0);
      const same = await createManualOrder(db, request({ input: override(10_000) }));
      expect(same.order.items[0]?.unitPriceMinor).toBe(10_000);
      await setRole(WorkspaceRole.ADMIN);
      const overridden = await createManualOrder(
        db,
        request({ permissions: ADMIN, input: override(9_000) })
      );
      expect(overridden.order.items[0]).toMatchObject({ unitPriceMinor: 9_000, grossMinor: 9_000 });
    });
  });

  describe('idempotency', () => {
    it('replays the first order for the same key and request, in any id case', async () => {
      const first = await createManualOrder(db, request({}, 'replay-key'));
      const second = await createManualOrder(
        db,
        request(
          {
            input: body({
              customerId: tenant.customerId.toUpperCase(),
              lines: [{ variantId: tenant.variantId.toUpperCase(), quantity: 2, discountMinor: 0 }],
            }),
          },
          'replay-key'
        )
      );
      expect(second.replayed).toBe(true);
      expect(second.order).toEqual(first.order);
      expect(await orderCount()).toBe(1);
      const next = await createManualOrder(db, request({}, 'next-key'));
      expect(next.order.orderNumber).toBe('ORD-000002');
      expect(await db.select().from(orderItems)).toHaveLength(2);
    });

    it('refuses the same key with another request or another member', async () => {
      await createManualOrder(db, request({}, 'conflict-key'));
      expect(
        await refusal(
          createManualOrder(
            db,
            request(
              {
                input: body({
                  lines: [{ variantId: tenant.variantId, quantity: 3, discountMinor: 0 }],
                }),
              },
              'conflict-key'
            )
          )
        )
      ).toMatchObject({ kind: 'idempotency_conflict' });
      const another = await addCatalogMember(db, tenant.workspaceId, WorkspaceRole.AGENT);
      expect(
        await refusal(
          createManualOrder(
            db,
            request({ memberId: another.memberId, userId: another.userId }, 'conflict-key')
          )
        )
      ).toMatchObject({ kind: 'idempotency_conflict' });
      expect(
        await refusal(
          createManualOrder(
            db,
            request({ memberId: other.memberId, userId: other.userId }, 'conflict-key')
          )
        )
      ).toMatchObject({ kind: 'forbidden' });
      expect(await orderCount()).toBe(1);
    });

    it('creates exactly one order when the same key arrives concurrently', async () => {
      const results = await Promise.all(
        Array.from({ length: 8 }, () => createManualOrder(db, request({}, 'race-key')))
      );
      expect(results.filter((result) => !result.replayed)).toHaveLength(1);
      expect(new Set(results.map((result) => result.order.id)).size).toBe(1);
      expect(await orderCount()).toBe(1);
      const [counter] = await db
        .select()
        .from(orderCounters)
        .where(eq(orderCounters.workspaceId, tenant.workspaceId));
      expect(counter?.nextSequence).toBe(2);
    });

    it('serialises one key across the workspace id in any case, keeping the key exact', async () => {
      const upperId = tenant.workspaceId.toUpperCase();
      const results = await Promise.all(
        Array.from({ length: 8 }, (_, index) =>
          createManualOrder(
            db,
            request(
              { workspaceId: index % 2 === 0 ? tenant.workspaceId : upperId },
              'mixed-case-key'
            )
          )
        )
      );
      expect(results.filter((result) => !result.replayed)).toHaveLength(1);
      expect(new Set(results.map((result) => result.order.id)).size).toBe(1);
      expect(await orderCount()).toBe(1);
      const [counter] = await db
        .select()
        .from(orderCounters)
        .where(eq(orderCounters.workspaceId, tenant.workspaceId));
      expect(counter?.nextSequence).toBe(2);
      // The key is compared exactly: the same letters in another case are a different key, so a new order.
      const otherCase = await createManualOrder(db, request({}, 'MIXED-CASE-KEY'));
      expect(otherCase.replayed).toBe(false);
      expect(otherCase.order.orderNumber).toBe('ORD-000002');
    });

    it('gives concurrent different keys distinct, gap-free numbers', async () => {
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, index) =>
          createManualOrder(db, request({}, 'parallel-' + index))
        )
      );
      const numbers = results.map((result) => result.order.orderNumber).sort();
      expect(numbers).toEqual(
        Array.from({ length: 10 }, (_, index) => `ORD-${String(index + 1).padStart(6, '0')}`)
      );
    });

    it('does not burn a number on a refused request', async () => {
      await refusal(createManualOrder(db, request({ input: body({ customerId: randomUUID() }) })));
      const created = await createManualOrder(db, request());
      expect(created.order.orderNumber).toBe('ORD-000001');
    });

    it('burns no number when the order header itself is refused', async () => {
      const brokenAddress = { ...ADDRESS, postalCode: '12' };
      await expect(
        createManualOrder(db, request({ input: body({ shippingAddress: brokenAddress }) }))
      ).rejects.toThrow();
      expect(await orderCount()).toBe(0);
      expect(await db.select().from(orderItems)).toHaveLength(0);
      const created = await createManualOrder(db, request());
      expect(created.order.orderNumber).toBe('ORD-000001');
    });

    it('rolls back the order header and its number when a line insert fails after the header is written', async () => {
      // Test-only failure injection: the trigger runs inside the create transaction on the first line insert,
      // reports what that transaction can already see, then aborts.
      await db.execute(
        sql.raw(`
          create function sd_test_fail_order_item_insert() returns trigger language plpgsql as $$
          begin
            raise exception 'injected line failure: header_visible=%, next_sequence=%',
              exists (select 1 from orders where id = new.order_id),
              (select next_sequence from order_counters where workspace_id = new.workspace_id);
          end $$`)
      );
      await db.execute(
        sql.raw(`
          create trigger sd_test_fail_order_item_insert before insert on order_items
          for each row execute function sd_test_fail_order_item_insert()`)
      );
      let failure: unknown;
      try {
        await createManualOrder(db, request({}, 'injected-key'));
      } catch (error) {
        failure = error;
      } finally {
        await db.execute(sql.raw('drop trigger sd_test_fail_order_item_insert on order_items'));
        await db.execute(sql.raw('drop function sd_test_fail_order_item_insert()'));
      }
      // The injected failure, not a validation refusal, aborted the request after the header and number existed.
      expect(failure).toBeDefined();
      expect(failure).not.toBeInstanceOf(OrderRequestError);
      const cause = (failure as { cause?: { message?: string } }).cause;
      expect(cause?.message).toBe('injected line failure: header_visible=t, next_sequence=2');

      expect(await orderCount()).toBe(0);
      expect(await db.select().from(orderItems)).toHaveLength(0);
      expect(await db.select().from(orderCounters)).toHaveLength(0);
      expect(await db.select().from(stockMovements)).toHaveLength(0);

      // The key and the number were not consumed: the same key now creates the first order.
      const created = await createManualOrder(db, request({}, 'injected-key'));
      expect(created.replayed).toBe(false);
      expect(created.order.orderNumber).toBe('ORD-000001');
      expect(await orderCount()).toBe(1);
    });
  });

  describe('HTTP route', () => {
    /** Mounts the route over the real service for a member of the tenant with the given role. */
    function appFor(role: WorkspaceRole, createEnabled = true) {
      return new Hono().route(
        '/',
        createOrderRoutes({
          ...UNUSED_FULFILMENT_STEPS,
          getSessionUser: async () => ({ id: tenant.userId, name: 'Seller', role: 'user' }),
          findMembership: async (workspaceId) =>
            workspaceId === tenant.workspaceId ? { memberId: tenant.memberId, role } : null,
          createOrder: (created) => createManualOrder(db, created),
          createEnabled,
          manualCreateEnabled: createEnabled,
          listOrders: (listed) => listOrders(db, listed),
          readOrder: (read) => getOrder(db, read),
          confirmOrder: (confirmed) => confirmOrder(db, confirmed),
          cancelOrder: (cancelled) => cancelOrder(db, cancelled),
        })
      );
    }
    const path = () => `/api/workspaces/${tenant.workspaceId}/orders`;
    /** Posts a body with an idempotency key. */
    function post(app: Hono, payload: unknown, key = 'http-key', url = path()) {
      return app.request(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify(payload),
      });
    }

    it('creates, replays and conflicts over HTTP without leaking internals', async () => {
      const app = appFor(WorkspaceRole.AGENT);
      const created = await post(app, body());
      expect(created.status).toBe(201);
      const json = await created.json();
      expect(json.order).toMatchObject({
        orderNumber: 'ORD-000001',
        status: 'new',
        paymentStatus: 'unpaid',
      });
      expect(JSON.stringify(json)).not.toMatch(
        /workspaceId|requestHash|idempotencyKey|purchasePrice/
      );

      const replay = await post(app, body());
      expect(replay.status).toBe(200);
      expect((await replay.json()).order.id).toBe(json.order.id);

      const conflict = await post(
        app,
        body({ lines: [{ variantId: tenant.variantId, quantity: 5, discountMinor: 0 }] })
      );
      expect(conflict.status).toBe(409);
      expect((await conflict.json()).error.code).toBe('idempotency_conflict');
    });

    it('applies the price override permission, tenancy and body validation', async () => {
      const priced = body({
        lines: [
          { variantId: tenant.variantId, quantity: 1, unitPriceMinor: 5_000, discountMinor: 0 },
        ],
      });
      expect((await post(appFor(WorkspaceRole.AGENT), priced)).status).toBe(403);
      const discounted = body({
        lines: [{ variantId: tenant.variantId, quantity: 1, discountMinor: 100 }],
      });
      expect((await post(appFor(WorkspaceRole.AGENT), discounted, 'discount')).status).toBe(403);
      await setRole(WorkspaceRole.OWNER);
      expect((await post(appFor(WorkspaceRole.OWNER), discounted, 'discount-ok')).status).toBe(201);
      await setRole(WorkspaceRole.ADMIN);
      expect((await post(appFor(WorkspaceRole.ADMIN), priced, 'priced')).status).toBe(201);
      await setRole(WorkspaceRole.AGENT);

      const app = appFor(WorkspaceRole.AGENT);
      const foreignCustomer = await post(app, body({ customerId: other.customerId }), 'foreign');
      expect(foreignCustomer.status).toBe(422);
      expect((await foreignCustomer.json()).error.fields).toHaveProperty('customerId');

      const forged = await post(app, { ...body(), totalMinor: 1, status: 'paid' }, 'forged');
      expect(forged.status).toBe(422);

      const otherWorkspace = await post(
        app,
        body(),
        'cross',
        `/api/workspaces/${other.workspaceId}/orders`
      );
      expect(otherWorkspace.status).toBe(404);
      expect(await orderCount(other.workspaceId)).toBe(0);
    });

    it('writes nothing while the create gate is off, and counts no number', async () => {
      const app = appFor(WorkspaceRole.OWNER, false);
      const response = await post(app, body(), 'gated');
      expect(response.status).toBe(503);
      expect((await response.json()).error.code).toBe('service_unavailable');
      expect(await orderCount()).toBe(0);
      expect(await db.select().from(orderItems)).toHaveLength(0);
      expect(await db.select().from(orderCounters)).toHaveLength(0);
      expect(await db.select().from(stockMovements)).toHaveLength(0);
      const [variant] = await db
        .select()
        .from(productVariants)
        .where(eq(productVariants.id, tenant.variantId));
      expect(variant).toMatchObject({ onHand: 10, reserved: 0 });
    });
  });
});
