import { randomUUID } from 'node:crypto';

import { WorkspaceRole, WorkspaceStatus } from '@repo/contracts';
import { users, workspaceMembers, workspaces, type Database } from '@repo/database';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';

import { getOrder, listOrders } from '../../src/modules/orders/readOrders';
import { createOrderRoutes } from '../../src/modules/orders/routes';
import { UNUSED_FULFILMENT_STEPS } from '../utils/fulfilmentRouteStubs';
import { createOrder, orderTenant, type OrderTenant } from '../utils/orderFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

describe('order read routes bound to the live actor (real Postgres)', () => {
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

  async function addUser() {
    const token = randomUUID().replaceAll('-', '').slice(0, 16);
    const [user] = await db
      .insert(users)
      .values({ email: token + '@example.test', name: 'Other', username: 'other_' + token })
      .returning();
    return user!.id;
  }

  const removeMember = () =>
    db
      .update(workspaceMembers)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMembers.id, tenant.memberId));
  const rebindMember = async () => {
    const userId = await addUser();
    return db
      .update(workspaceMembers)
      .set({ userId })
      .where(eq(workspaceMembers.id, tenant.memberId));
  };
  const suspendWorkspace = () =>
    db
      .update(workspaces)
      .set({ status: WorkspaceStatus.DELETING })
      .where(eq(workspaces.id, tenant.workspaceId));

  /** The real routes over real readers; `gap` runs after the membership middleware answered and before the service reads. */
  function mount(
    sessionUserId: string,
    gap: () => Promise<unknown> = async () => undefined,
    afterRead?:
      | 'session-ended'
      | 'membership-lost'
      | 'role-changed'
      | 'session-ended-during-membership'
      | 'session-swapped-during-membership'
  ) {
    let readCompleted = false;
    let membershipRevalidated = false;
    /** Marks the reader as finished, so the next auth/membership lookup can simulate a retirement. */
    async function markRead<T>(result: Promise<T>) {
      const value = await result;
      readCompleted = true;
      return value;
    }
    const app = new Hono().route(
      '/',
      createOrderRoutes({
        ...UNUSED_FULFILMENT_STEPS,
        getSessionUser: async () =>
          readCompleted &&
          (afterRead === 'session-ended' ||
            (membershipRevalidated && afterRead === 'session-ended-during-membership'))
            ? null
            : {
                id:
                  membershipRevalidated && afterRead === 'session-swapped-during-membership'
                    ? 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
                    : sessionUserId,
                name: 'Seller',
                role: 'user',
              },
        findMembership: async () => {
          if (readCompleted && afterRead === 'membership-lost') return null;
          const claim = {
            memberId: tenant.memberId,
            role:
              readCompleted && afterRead === 'role-changed'
                ? WorkspaceRole.AGENT
                : WorkspaceRole.OWNER,
          };
          await gap();
          if (readCompleted) membershipRevalidated = true;
          return claim;
        },
        createOrder: async () => {
          throw new Error('Not used by the read tests.');
        },
        createEnabled: false,
        manualCreateEnabled: false,
        listOrders: (request) => markRead(listOrders(db, request)),
        readOrder: (request) => markRead(getOrder(db, request)),
        confirmOrder: async () => {
          throw new Error('Not used by the read tests.');
        },
        cancelOrder: async () => {
          throw new Error('Not used by the read tests.');
        },
      })
    );
    const base = `/api/workspaces/${tenant.workspaceId}/orders`;
    return {
      list: () => app.request(base),
      search: () =>
        app.request(`${base}/search`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ limit: 25, search: 'ORD-0000' }),
        }),
      detail: (orderId: string) => app.request(`${base}/${orderId}`),
    };
  }

  it.each(['list', 'search', 'detail'] as const)(
    'serves %s while the member is unchanged',
    async (call) => {
      const { order } = await createOrder(db, tenant);
      const response = await mount(tenant.userId)[call](order.id);
      expect(response.status).toBe(200);
    }
  );

  it.each([
    ['removal', removeMember],
    ['rebinding', rebindMember],
    ['suspension of the workspace', suspendWorkspace],
  ])(
    'refuses every read when a %s commits between the middleware and the service',
    async (_label, change) => {
      for (const call of ['list', 'search', 'detail'] as const) {
        await test.truncateAll();
        tenant = await orderTenant(db);
        const { order } = await createOrder(db, tenant);
        let changed = false;
        const response = await mount(tenant.userId, async () => {
          if (!changed) await change();
          changed = true;
        })[call](order.id);
        expect(response.status).toBe(404);
        const text = await response.text();
        expect(JSON.parse(text).error.code).toBe('workspace_not_found');
        expect(text).not.toContain(order.id);
        expect(text).not.toContain('ORD-');
      }
    }
  );

  it.each(['list', 'search', 'detail'] as const)(
    'refuses %s for a session user that is not the member the middleware named',
    async (call) => {
      const { order } = await createOrder(db, tenant);
      const response = await mount(await addUser())[call](order.id);
      expect(response.status).toBe(404);
      expect((await response.json()).error.code).toBe('workspace_not_found');
    }
  );

  it.each([
    ['session-ended', 401, 'unauthorized'],
    ['membership-lost', 404, 'workspace_not_found'],
    ['session-ended-during-membership', 401, 'unauthorized'],
    ['session-swapped-during-membership', 401, 'unauthorized'],
    ['role-changed', 403, 'forbidden'],
  ] as const)('discards all reads when the %s after the snapshot', async (change, status, code) => {
    for (const call of ['list', 'search', 'detail'] as const) {
      const { order } = await createOrder(db, tenant);
      const response = await mount(tenant.userId, async () => undefined, change)[call](order.id);
      expect(response.status).toBe(status);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      const text = await response.text();
      expect(JSON.parse(text).error.code).toBe(code);
      expect(text).not.toContain(order.id);
      expect(text).not.toContain('ORD-');
    }
  });

  it('keeps the detail answer for a missing order a 404 not_found, distinct from a refused actor', async () => {
    const response = await mount(tenant.userId).detail(randomUUID());
    expect(response.status).toBe(404);
    expect((await response.json()).error.code).toBe('not_found');
  });
});
