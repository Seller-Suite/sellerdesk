import { CUSTOMER_PICKER_LIMIT, WorkspaceRole, WorkspaceStatus } from '@repo/contracts';
import { customers, workspaceMembers, workspaces, type Database } from '@repo/database';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';

import { createApp } from '../../src/app';
import { createOrderCustomerRoutes } from '../../src/modules/orderCustomers/routes';
import { searchOrderCustomers } from '../../src/modules/orderCustomers/searchCustomers';
import { inboxTenant } from '../utils/inboxFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

describe('manual order customer picker (real Postgres)', () => {
  let test: TestDatabase;
  let db: Database;
  let tenant: Awaited<ReturnType<typeof inboxTenant>>;
  let other: Awaited<ReturnType<typeof inboxTenant>>;
  let userId: string;
  let knownCustomerId: string;

  beforeAll(async () => {
    test = await createTestDatabase();
    db = test.db;
  });

  afterAll(async () => {
    await test?.dispose();
  });

  beforeEach(async () => {
    await test.truncateAll();
    tenant = await inboxTenant(db);
    other = await inboxTenant(db);
    const [member] = await db
      .select({ userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .where(eq(workspaceMembers.id, tenant.memberId));
    userId = member!.userId!;
    const [known] = await db
      .insert(customers)
      .values({
        workspaceId: tenant.workspaceId,
        displayName: 'TEST-ONLY Alice',
        phoneE164: '+12025550100',
        email: 'alice@example.test',
        locationLabel: 'TEST-ONLY Location',
      })
      .returning({ id: customers.id });
    knownCustomerId = known!.id;
    await db.insert(customers).values([
      {
        workspaceId: tenant.workspaceId,
        displayName: 'TEST-ONLY Alice erased',
        phoneE164: '+12025550101',
        erasedAt: new Date(),
      },
      {
        workspaceId: other.workspaceId,
        displayName: 'TEST-ONLY Alice foreign',
        phoneE164: '+12025550100',
      },
      { workspaceId: tenant.workspaceId, displayName: 'TEST-ONLY 100%_!' },
      { workspaceId: tenant.workspaceId, displayName: 'TEST-ONLY 100abc' },
    ]);
  });

  /** Builds the real composed HTTP entry; intentionally allows a stale middleware claim to test service recheck. */
  function app({ createEnabled = true, memberId = tenant.memberId, sessionId = userId } = {}) {
    const routes = createOrderCustomerRoutes({
      getSessionUser: async () => ({ id: sessionId, name: 'TEST-ONLY User', role: 'user' }),
      findMembership: async (workspaceId) =>
        workspaceId === tenant.workspaceId ? { memberId, role: WorkspaceRole.AGENT } : null,
      searchCustomers: (request) => searchOrderCustomers(db, request),
      createEnabled,
    });
    return createApp({
      corsOrigins: [],
      authHandler: new Hono() as never,
      inboxRoutes: new Hono() as never,
      productRoutes: new Hono() as never,
      workspaceRoutes: new Hono() as never,
      orderCustomerRoutes: routes,
    });
  }

  /** Sends an explicit private search against the tenant-scoped route. */
  async function search(
    server: ReturnType<typeof app>,
    text: string,
    workspaceId = tenant.workspaceId
  ) {
    return server.request(`/api/workspaces/${workspaceId}/order-customers/search`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ search: text }),
    });
  }

  it('matches current names case-insensitively and formatted phone fragments, hides erased and other tenants, exposes only masked digits', async () => {
    const server = app();
    expect((await search(server, 'abc\u0000')).status).toBe(422);
    const expected = {
      items: [{ customerId: knownCustomerId, displayName: 'TEST-ONLY Alice', phoneLast4: '0100' }],
      hasMore: false,
    };
    for (const query of ['alice', '+1 (202) 555-0100', '0100']) {
      const response = await search(server, query);
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      expect(await response.json()).toEqual(expected);
    }
    expect((await search(server, 'Alice', other.workspaceId)).status).toBe(404);
    expect(await (await search(server, 'does not exist')).json()).toEqual({
      items: [],
      hasMore: false,
    });
  });

  it('escapes LIKE metacharacters and bounds an overly broad match to a stable order', async () => {
    const server = app();
    const literal = await (await search(server, '%_!')).json();
    expect(literal).toEqual({
      items: [
        { customerId: expect.any(String), displayName: 'TEST-ONLY 100%_!', phoneLast4: null },
      ],
      hasMore: false,
    });
    await db.insert(customers).values(
      Array.from({ length: CUSTOMER_PICKER_LIMIT + 2 }, (_, index) => ({
        workspaceId: tenant.workspaceId,
        displayName: 'TEST-ONLY Batch ' + String(index).padStart(2, '0'),
      }))
    );
    const first = await (await search(server, 'Batch')).json();
    expect(first.items).toHaveLength(CUSTOMER_PICKER_LIMIT);
    expect(first.hasMore).toBe(true);
    expect(first.items[0].displayName).toBe('TEST-ONLY Batch 00');
    expect(first.items.at(-1).displayName).toBe('TEST-ONLY Batch 19');
    expect(await (await search(server, 'Batch 21')).json()).toEqual({
      items: [
        { customerId: expect.any(String), displayName: 'TEST-ONLY Batch 21', phoneLast4: null },
      ],
      hasMore: false,
    });
  });

  it('refuses a stale or wrong session, cross-tenant member, removed member, disabled gate and inactive workspace', async () => {
    expect((await search(app({ createEnabled: false }), 'Alice')).status).toBe(503);
    expect((await search(app({ memberId: other.memberId }), 'Alice')).status).toBe(403);
    expect(
      (await search(app({ sessionId: '11111111-1111-4111-8111-111111111111' }), 'Alice')).status
    ).toBe(403);
    const server = app();
    await db
      .update(workspaceMembers)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMembers.id, tenant.memberId));
    expect((await search(server, 'Alice')).status).toBe(403);
    await db
      .update(workspaceMembers)
      .set({ removedAt: null })
      .where(eq(workspaceMembers.id, tenant.memberId));
    await db
      .update(workspaces)
      .set({ status: WorkspaceStatus.DELETING })
      .where(eq(workspaces.id, tenant.workspaceId));
    expect((await search(server, 'Alice')).status).toBe(403);
  });
});
