import { randomUUID } from 'node:crypto';
import {
  WorkspaceRole,
  WorkspaceStatus,
  actorBoundInvoiceDraftResponseSchema,
} from '@repo/contracts';
import { users, workspaceMembers, workspaces, type Database } from '@repo/database';
import { eq } from 'drizzle-orm';
import { createActorBoundInvoiceDraftRoutes } from '../../src/modules/orders/invoiceDraftRoutes';
import { getOrder } from '../../src/modules/orders/readOrders';
import { createOrder, orderTenant, type OrderTenant } from '../utils/orderFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

describe('staged invoice draft actor-bound read (disposable Postgres)', () => {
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
  });

  /** Invokes the real existing actor-bound RR reader; the gap simulates retirement before its first SQL. */
  function request(orderId: string, gap?: () => Promise<unknown>) {
    let before = true;
    const app = createActorBoundInvoiceDraftRoutes({
      getSessionUser: async () => ({ id: tenant.userId, name: 'TEST', role: 'user' }),
      findMembership: async () => {
        if (before) {
          before = false;
          await gap?.();
        }
        return { memberId: tenant.memberId, role: WorkspaceRole.OWNER };
      },
      readOrder: (input) => getOrder(db, input),
    });
    return app.request(`/api/workspaces/${tenant.workspaceId}/orders/${orderId}/invoice-draft`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedMemberId: tenant.memberId }),
    });
  }

  it('projects the original tenant order only, excluding all identity and notes fields', async () => {
    const { order } = await createOrder(db, tenant);
    const response = await request(order.id);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const data = actorBoundInvoiceDraftResponseSchema.parse(await response.json());
    expect(data).toMatchObject({
      memberId: tenant.memberId,
      workspaceId: tenant.workspaceId,
      order: { id: order.id, totals: { totalMinor: order.totalMinor } },
    });
    expect(data.order).not.toHaveProperty('customerId');
    expect(data.order).not.toHaveProperty('shippingAddress');
    expect(data.order).not.toHaveProperty('notes');
    expect(data.order.items[0]).not.toHaveProperty('variantId');
    expect(data.order.items[0]).not.toHaveProperty('sku');
  });

  it('does not reveal an order in another tenant', async () => {
    const other = await orderTenant(db);
    const { order } = await createOrder(db, other);
    const response = await request(order.id);
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain(order.id);
  });

  it('allows a demoted member when current role still permits orders.read', async () => {
    const { order } = await createOrder(db, tenant);
    const response = await request(order.id, async () => {
      await db
        .update(workspaceMembers)
        .set({ role: WorkspaceRole.AGENT })
        .where(eq(workspaceMembers.id, tenant.memberId));
    });
    expect(response.status).toBe(200);
  });

  it.each(['removed', 'rebound', 'suspended'] as const)(
    'refuses an actor %s after middleware but before the RR snapshot',
    async (change) => {
      const { order } = await createOrder(db, tenant);
      const response = await request(order.id, async () => {
        if (change === 'suspended') {
          await db
            .update(workspaces)
            .set({ status: WorkspaceStatus.DELETING })
            .where(eq(workspaces.id, tenant.workspaceId));
        } else if (change === 'removed') {
          await db
            .update(workspaceMembers)
            .set({ removedAt: new Date() })
            .where(eq(workspaceMembers.id, tenant.memberId));
        } else {
          const token = randomUUID().replaceAll('-', '').slice(0, 16);
          const [newUser] = await db
            .insert(users)
            .values({ email: token + '@example.test', name: 'TEST', username: 'test_' + token })
            .returning();
          await db
            .update(workspaceMembers)
            .set({ userId: newUser!.id })
            .where(eq(workspaceMembers.id, tenant.memberId));
        }
      });
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain(order.id);
    }
  );
});
