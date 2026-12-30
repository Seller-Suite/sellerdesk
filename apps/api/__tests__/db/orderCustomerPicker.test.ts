import { CUSTOMER_PICKER_LIMIT, WorkspaceRole, WorkspaceStatus } from '@repo/contracts';
import { customers, workspaceMembers, workspaces, type Database } from '@repo/database';
import { eq, sql } from 'drizzle-orm';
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

  it('stores and finds names at the 120 code-point boundary, in Malayalam and emoji, and refuses 121 or a lone surrogate', async () => {
    const emoji120 = '\u{1F600}'.repeat(120);
    const malayalam120 = '\u0D2E'.repeat(120);
    const mixed = '\u0D2E\u0D32\u0D2F\u0D3E\u0D33\u0D02 \u{1F600} TEST-ONLY';
    await db.insert(customers).values([
      { workspaceId: tenant.workspaceId, displayName: emoji120, phoneE164: '+12025550777' },
      { workspaceId: tenant.workspaceId, displayName: malayalam120 },
      { workspaceId: tenant.workspaceId, displayName: mixed },
      { workspaceId: other.workspaceId, displayName: '\u{1F600}'.repeat(60) + ' foreign' },
    ]);
    await expect(
      db.insert(customers).values({
        workspaceId: tenant.workspaceId,
        displayName: '\u{1F600}'.repeat(121),
      })
    ).rejects.toThrow();
    const lengthRows = await db.execute<{ chars: number; units: number }>(
      sql`select char_length(display_name) as chars, octet_length(display_name) as units
          from customers where display_name = ${emoji120}`
    );
    const lengthRow = lengthRows[0];
    if (!lengthRow) throw new Error('Expected the stored 120-code-point customer row to exist.');
    const { chars, units } = lengthRow;
    expect(lengthRows).toHaveLength(1);
    expect(chars).toBe(120);
    expect(units).toBe(480);

    const server = app();
    const names = async (text: string) => {
      const response = await search(server, text);
      expect(response.status).toBe(200);
      const body = (await response.json()) as { items: { displayName: string }[] };
      return body.items.map((entry) => entry.displayName);
    };
    expect(await names(emoji120)).toEqual([emoji120]);
    expect(await names('\u{1F600}'.repeat(3))).toEqual([emoji120]);
    expect(await names(malayalam120)).toEqual([malayalam120]);
    expect(await names('\u0D2E\u0D32\u0D2F')).toEqual([mixed]);
    expect(await names('\u{1F600} test-only')).toEqual([mixed]);
    expect(await names('\u{1F600}'.repeat(60) + ' foreign')).toEqual([]);
    expect((await search(server, '\u{1F600}'.repeat(121))).status).toBe(422);
    for (const bad of ['abc\ud83d', 'abc\ude00', '\ude00\ud83dabc'])
      expect((await search(server, bad)).status).toBe(422);
  });
});
