import { randomUUID } from 'node:crypto';

import { WorkspaceRole, permissionsForRole } from '@repo/contracts';
import {
  orderItems,
  orderPaymentEntries,
  orders,
  productVariants,
  stockMovements,
  type Database,
} from '@repo/database';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';

import { cancelOrder } from '../../src/modules/orders/cancelOrder';
import { confirmOrder } from '../../src/modules/orders/confirmOrder';
import { getOrder, listOrders } from '../../src/modules/orders/readOrders';
import { createOrderRoutes } from '../../src/modules/orders/routes';
import { UNUSED_FULFILMENT_STEPS } from '../utils/fulfilmentRouteStubs';
import {
  addPaymentEntry,
  buildOrder,
  createOrder,
  type OrderTenant,
  orderTenant,
} from '../utils/orderFixtures';
import { PG_ERROR_CODES, rejectedPg, rejectedPgCode } from '../utils/pgError';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

const AGENT = permissionsForRole(WorkspaceRole.AGENT);

/**
 * Characterizes what the merged order domain does today when something tries to edit a placed order.
 * There is no edit policy yet (docs/order-management/orderEditPolicyDecision.md), so these tests pin
 * the current refusals; they must be replaced by the edit tests once the policy is decided.
 */
describe('placed-order edit attempts are refused today and change nothing (real Postgres)', () => {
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
    tenant = await orderTenant(db, 10);
  });

  /** Places a synthetic order, confirms it (reserving stock) and records an advance payment. */
  async function confirmedOrderWithAdvance(quantity = 3, advanceMinor = 5_000) {
    const { order, items } = await createOrder(db, tenant, [{ quantity }]);
    await confirmOrder(db, {
      workspaceId: tenant.workspaceId,
      memberId: tenant.memberId,
      permissions: AGENT,
      orderId: order.id,
    });
    await addPaymentEntry(db, tenant, order.id, 'payment', advanceMinor);
    return { orderId: order.id, itemId: items[0]!.id };
  }

  /** Everything an edit could have moved: the order row, its lines, the stock level, the reserve ledger and the payment ledger. */
  async function snapshot(orderId: string) {
    const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
    const lines = await db.select().from(orderItems).where(eq(orderItems.orderId, orderId));
    const [variant] = await db
      .select()
      .from(productVariants)
      .where(eq(productVariants.id, tenant.variantId));
    const movements = await db
      .select()
      .from(stockMovements)
      .where(eq(stockMovements.workspaceId, tenant.workspaceId));
    const payments = await db
      .select()
      .from(orderPaymentEntries)
      .where(eq(orderPaymentEntries.orderId, orderId));
    return { order, lines, variant, movements, payments };
  }

  describe('direct database edits', () => {
    it('refuses to change or remove a confirmed order line and leaves the reservation intact', async () => {
      const { orderId, itemId } = await confirmedOrderWithAdvance();
      const before = await snapshot(orderId);

      for (const set of [{ quantity: 1 }, { unitPriceMinor: 1 }, { discountMinor: 1 }]) {
        await expect(
          rejectedPgCode(db.update(orderItems).set(set).where(eq(orderItems.id, itemId)))
        ).resolves.toBe(PG_ERROR_CODES.RESTRICT_VIOLATION);
      }
      await expect(
        rejectedPgCode(db.delete(orderItems).where(eq(orderItems.orderId, orderId)))
      ).resolves.toBe(PG_ERROR_CODES.RESTRICT_VIOLATION);

      expect(await snapshot(orderId)).toEqual(before);
      expect(before.variant).toMatchObject({ onHand: 10, reserved: 3 });
      expect(before.movements.map((movement) => movement.kind)).toEqual(['reserve']);
    });

    it('refuses to change the frozen totals, shipping charge or line count of a confirmed order', async () => {
      const { orderId } = await confirmedOrderWithAdvance();
      const before = await snapshot(orderId);

      for (const set of [
        { totalMinor: 1 },
        { subtotalMinor: 1 },
        { taxMinor: 1 },
        { shippingMinor: 100 },
        { lineCount: 2 },
      ]) {
        await expect(
          rejectedPgCode(db.update(orders).set(set).where(eq(orders.id, orderId)))
        ).resolves.toMatch(/^(23001|23503)$/);
      }

      expect(await snapshot(orderId)).toEqual(before);
    });

    it('refuses to append a line to a confirmed order, so a quantity increase cannot be made by adding a line', async () => {
      const { orderId } = await confirmedOrderWithAdvance();
      const before = await snapshot(orderId);
      const extra = buildOrder(tenant, [{ quantity: 1 }]).items(orderId)[0]!;

      const refusal = await rejectedPg(db.insert(orderItems).values({ ...extra, position: 2 }));

      expect(refusal.code).toBe(PG_ERROR_CODES.CHECK_VIOLATION);
      expect(refusal.constraint).toBe('orders_item_totals');
      expect(await snapshot(orderId)).toEqual(before);
    });

    it('does not let a second reserve row stand in for a reservation top-up on an existing line', async () => {
      const { orderId, itemId } = await confirmedOrderWithAdvance();
      const before = await snapshot(orderId);

      const refusal = await rejectedPg(
        db.insert(stockMovements).values({
          workspaceId: tenant.workspaceId,
          orderItemId: itemId,
          variantId: tenant.variantId,
          kind: 'reserve',
          quantity: 2,
          createdByMemberId: tenant.memberId,
        })
      );

      expect(refusal).toEqual({
        code: PG_ERROR_CODES.UNIQUE_VIOLATION,
        constraint: 'stock_movements_idx_0',
      });
      expect(await snapshot(orderId)).toEqual(before);
    });
  });

  describe('HTTP surface', () => {
    /** Mounts the real order routes with the write gate on, for a member of the tenant. */
    function appForTenant() {
      return new Hono().route(
        '/',
        createOrderRoutes({
          ...UNUSED_FULFILMENT_STEPS,
          getSessionUser: async () => ({ id: tenant.userId, name: 'Seller', role: 'user' }),
          findMembership: async (workspaceId) =>
            workspaceId === tenant.workspaceId
              ? { memberId: tenant.memberId, role: WorkspaceRole.AGENT }
              : null,
          createOrder: async () => {
            throw new Error('Not used.');
          },
          createEnabled: true,
          manualCreateEnabled: true,
          listOrders: (listed) => listOrders(db, listed),
          readOrder: (read) => getOrder(db, read),
          confirmOrder: (confirmed) => confirmOrder(db, confirmed),
          cancelOrder: (cancelled) => cancelOrder(db, cancelled),
        })
      );
    }

    it('serves the order itself in the same app, so the 404s below are unmatched routes and not a broken mount', async () => {
      const { orderId } = await confirmedOrderWithAdvance();

      const response = await appForTenant().request(
        `/api/workspaces/${tenant.workspaceId}/orders/${orderId}`
      );

      expect(response.status).toBe(200);
      expect((await response.json()).order).toMatchObject({ id: orderId, status: 'confirmed' });
    });

    it.each([
      ['PATCH', ''],
      ['PUT', ''],
      ['POST', '/edit'],
      ['PATCH', '/lines'],
      ['PUT', '/lines'],
      ['POST', '/lines'],
      ['POST', '/revisions'],
    ])(
      'mounts no %s /orders/:orderId%s edit route, so nothing is written',
      async (method, suffix) => {
        const { orderId } = await confirmedOrderWithAdvance();
        const before = await snapshot(orderId);

        const response = await appForTenant().request(
          `/api/workspaces/${tenant.workspaceId}/orders/${orderId}${suffix}`,
          {
            method,
            headers: {
              'content-type': 'application/json',
              'idempotency-key': 'edit-' + randomUUID(),
            },
            body: JSON.stringify({ expectedVersion: before.order!.version, lines: [] }),
          }
        );

        expect(response.status).toBe(404);
        expect(await snapshot(orderId)).toEqual(before);
      }
    );
  });
});
