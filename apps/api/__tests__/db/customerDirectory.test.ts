import { randomUUID } from 'node:crypto';

import {
  CUSTOMER_DIRECTORY_CURSOR_MAX_LENGTH,
  CUSTOMER_DIRECTORY_NAME_MAX,
  CUSTOMER_DIRECTORY_PAGE_SIZE,
  CUSTOMER_DIRECTORY_RECENT_ORDERS_LIMIT,
  customerDirectoryDetailSchema,
  customerDirectoryListResponseSchema,
  WorkspaceRole,
  WorkspaceStatus,
  type Permission,
} from '@repo/contracts';
import {
  customers,
  customerNotes,
  customerTags,
  inboxChannels,
  inboxContacts,
  orders,
  tags,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { eq, sql } from 'drizzle-orm';
import { Hono } from 'hono';

import { createApp } from '../../src/app';
import {
  getCustomerDirectoryDetail,
  listCustomerDirectory,
} from '../../src/modules/customers/directory';
import { createCustomerDirectoryRoutes } from '../../src/modules/customers/routes';
import { encodeCustomerCursor } from '../../src/modules/customers/utils';
import { inboxTenant } from '../utils/inboxFixtures';
import { createOrder, orderTenant, type OrderTenant } from '../utils/orderFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

// Lets one test simulate a role whose live permissions differ from what the middleware claimed.
const mockDeniedPermissions = new Set<string>();
jest.mock('@repo/contracts', () => {
  const actual = jest.requireActual('@repo/contracts');
  return {
    ...actual,
    roleHasPermission: (role: string, permission: string) =>
      !mockDeniedPermissions.has(permission) && actual.roleHasPermission(role, permission),
  };
});

const BASE = (workspaceId: string) => `/api/workspaces/${workspaceId}/customers`;
const FOREIGN_ID = '11111111-1111-4111-8111-111111111111';

describe('customer directory (real Postgres)', () => {
  let test: TestDatabase;
  let db: Database;
  let tenant: OrderTenant;
  let other: Awaited<ReturnType<typeof inboxTenant>>;
  let aliceId: string;

  beforeAll(async () => {
    test = await createTestDatabase();
    db = test.db;
  });

  afterAll(async () => {
    await test?.dispose();
  });

  beforeEach(async () => {
    mockDeniedPermissions.clear();
    await test.truncateAll();
    tenant = await orderTenant(db);
    other = await inboxTenant(db);
    await db.delete(customers).where(eq(customers.id, tenant.customerId));
    const [alice] = await db
      .insert(customers)
      .values({
        workspaceId: tenant.workspaceId,
        displayName: 'TEST-ONLY Alice',
        phoneE164: '+12025550100',
        email: 'alice@example.test',
        locationLabel: 'TEST-ONLY Location',
      })
      .returning({ id: customers.id });
    aliceId = alice!.id;
    await db.insert(customers).values([
      {
        workspaceId: tenant.workspaceId,
        displayName: 'TEST-ONLY Alice erased',
        erasedAt: new Date(),
      },
      { workspaceId: other.workspaceId, displayName: 'TEST-ONLY Alice foreign' },
      { workspaceId: tenant.workspaceId, displayName: 'TEST-ONLY 100%_!' },
      { workspaceId: tenant.workspaceId, displayName: 'TEST-ONLY 100abc' },
    ]);
  });

  /** Builds the real composed HTTP entry; the membership finder can claim stale data to test the service recheck. */
  function app({
    memberId = tenant.memberId,
    sessionId = tenant.userId,
    findMembership = true,
  }: { memberId?: string; sessionId?: string; findMembership?: boolean } = {}) {
    const routes = createCustomerDirectoryRoutes({
      getSessionUser: async () => ({ id: sessionId, name: 'TEST-ONLY User', role: 'user' }),
      findMembership: async (workspaceId) =>
        findMembership && workspaceId === tenant.workspaceId
          ? { memberId, role: WorkspaceRole.AGENT }
          : null,
      listCustomers: (request) => listCustomerDirectory(db, request),
      readCustomer: (request) => getCustomerDirectoryDetail(db, request),
    });
    return createApp({
      corsOrigins: [],
      authHandler: new Hono() as never,
      inboxRoutes: new Hono() as never,
      productRoutes: new Hono() as never,
      workspaceRoutes: new Hono() as never,
      customerDirectoryRoutes: routes,
    });
  }

  /** Sends an explicit private list or search request; terms and cursors stay in the body. */
  function list(
    server: ReturnType<typeof app>,
    body: Record<string, unknown> = {},
    workspaceId = tenant.workspaceId
  ) {
    return server.request(`${BASE(workspaceId)}/search`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  /** Reads one customer profile. */
  function read(
    server: ReturnType<typeof app>,
    customerId: string,
    workspaceId = tenant.workspaceId
  ) {
    return server.request(`${BASE(workspaceId)}/${customerId}`);
  }

  describe('list and search', () => {
    it('lists current customers in a stable name order, hiding erased and other tenants', async () => {
      const response = await list(app());
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      const page = customerDirectoryListResponseSchema.parse(await response.json());
      expect(page.items.map((item) => item.displayName)).toEqual([
        'TEST-ONLY 100%_!',
        'TEST-ONLY 100abc',
        'TEST-ONLY Alice',
      ]);
      expect(page.nextCursor).toBeNull();
    });

    it('matches names case-insensitively and formatted phone fragments, exposing only masked digits', async () => {
      const server = app();
      for (const search of ['alice', '+1 (202) 555-0100', '0100']) {
        const response = await list(server, { search });
        expect(response.status).toBe(200);
        const text = await response.text();
        expect(JSON.parse(text)).toEqual({
          items: [{ customerId: aliceId, displayName: 'TEST-ONLY Alice', phoneLast4: '0100' }],
          nextCursor: null,
        });
        for (const secret of [
          '+12025550100',
          '2025550100',
          'alice@example.test',
          'TEST-ONLY Location',
        ]) {
          expect(text).not.toContain(secret);
        }
      }
      expect(await (await list(server, { search: 'does not exist' })).json()).toEqual({
        items: [],
        nextCursor: null,
      });
    });

    it('escapes LIKE metacharacters', async () => {
      const page = await (await list(app(), { search: '%_!' })).json();
      expect(page.items.map((item: { displayName: string }) => item.displayName)).toEqual([
        'TEST-ONLY 100%_!',
      ]);
    });

    it('pages with an opaque keyset cursor without gaps or repeats, even when rows arrive between pages', async () => {
      await db.insert(customers).values(
        Array.from({ length: CUSTOMER_DIRECTORY_PAGE_SIZE + 5 }, (_, index) => ({
          workspaceId: tenant.workspaceId,
          displayName: 'TEST-ONLY Batch ' + String(index).padStart(2, '0'),
        }))
      );
      const server = app();
      const first = await (await list(server, { search: 'Batch' })).json();
      expect(first.items).toHaveLength(CUSTOMER_DIRECTORY_PAGE_SIZE);
      expect(first.nextCursor).toEqual(expect.any(String));
      expect(first.nextCursor).toMatch(/^[A-Za-z0-9_-]+$/);

      // A row that sorts before the cursor, and one after it, arrive between the two page reads.
      await db.insert(customers).values([
        { workspaceId: tenant.workspaceId, displayName: 'TEST-ONLY Batch 00 early' },
        { workspaceId: tenant.workspaceId, displayName: 'TEST-ONLY Batch 99 late' },
      ]);
      const second = await (
        await list(server, { search: 'Batch', cursor: first.nextCursor })
      ).json();
      const names = [...first.items, ...second.items].map(
        (item: { displayName: string }) => item.displayName
      );
      expect(new Set(names).size).toBe(names.length);
      expect(names.slice(0, CUSTOMER_DIRECTORY_PAGE_SIZE)).toEqual(
        first.items.map((item: { displayName: string }) => item.displayName)
      );
      expect(names.at(-1)).toBe('TEST-ONLY Batch 99 late');
      expect(second.nextCursor).toBeNull();
    });

    it('refuses malformed, tampered and unknown request bodies and any query string', async () => {
      const server = app();
      const first = await (await list(server, { search: 'TEST' })).json();
      expect(first.items.length).toBeGreaterThan(0);
      const realCursor = encodeCustomerCursor('TEST-ONLY Alice', aliceId);
      const forged = Buffer.concat([
        Buffer.from(aliceId.replaceAll('-', ''), 'hex'),
        Buffer.from([0xff, 0xfe]),
      ]).toString('base64url');
      for (const body of [
        { search: 'ab' },
        { search: 'abc\u0000' },
        { cursor: 'not a cursor' },
        { cursor: forged },
        { cursor: realCursor + 'A' },
        { search: 'abc', workspaceId: tenant.workspaceId },
      ]) {
        expect((await list(server, body)).status).toBe(422);
      }
      const withQuery = await server.request(`${BASE(tenant.workspaceId)}/search?search=Alice`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      expect(withQuery.status).toBe(422);
      expect(
        (
          await server.request(`${BASE(tenant.workspaceId)}/search`, {
            method: 'POST',
            headers: { 'content-type': 'text/plain' },
            body: '{}',
          })
        ).status
      ).toBeGreaterThanOrEqual(400);
    });

    it('is 404 for a workspace the caller does not belong to', async () => {
      expect((await list(app(), { search: 'Alice' }, other.workspaceId)).status).toBe(404);
      expect((await list(app({ findMembership: false }), { search: 'Alice' })).status).toBe(404);
    });
  });

  describe('detail', () => {
    it('returns the masked profile with channels, tags and order totals, and never private fields', async () => {
      const instagram = await db
        .insert(inboxChannels)
        .values({
          workspaceId: tenant.workspaceId,
          displayName: 'Test IG',
          type: 'instagram',
          providerIdentityRef: randomUUID(),
          status: 'connected',
          connectedAt: new Date(0),
        })
        .returning({ id: inboxChannels.id });
      await db.insert(inboxContacts).values([
        {
          workspaceId: tenant.workspaceId,
          channelId: tenant.channelId,
          identityRef: 'a',
          customerId: aliceId,
          customerLinkMethod: 'explicit' as const,
          customerLinkedAt: new Date(0),
        },
        {
          workspaceId: tenant.workspaceId,
          channelId: tenant.channelId,
          identityRef: 'b',
          customerId: aliceId,
          customerLinkMethod: 'explicit' as const,
          customerLinkedAt: new Date(0),
        },
        {
          workspaceId: tenant.workspaceId,
          channelId: instagram[0]!.id,
          identityRef: 'c',
          customerId: aliceId,
          customerLinkMethod: 'explicit' as const,
          customerLinkedAt: new Date(0),
        },
      ]);
      const [vip, early] = await db
        .insert(tags)
        .values([
          { workspaceId: tenant.workspaceId, name: 'VIP', nameKey: 'vip' },
          { workspaceId: tenant.workspaceId, name: 'Early', nameKey: 'early' },
        ])
        .returning({ id: tags.id });
      await db.insert(customerTags).values([
        { workspaceId: tenant.workspaceId, customerId: aliceId, tagId: vip!.id },
        { workspaceId: tenant.workspaceId, customerId: aliceId, tagId: early!.id },
      ]);
      await db.insert(customerNotes).values({
        workspaceId: tenant.workspaceId,
        customerId: aliceId,
        body: 'TEST-ONLY private note',
        authorMemberId: tenant.memberId,
      });
      const mine = { ...tenant, customerId: aliceId };
      const placed = [];
      for (let index = 0; index < CUSTOMER_DIRECTORY_RECENT_ORDERS_LIMIT + 2; index += 1) {
        placed.push(await createOrder(db, mine, [{ quantity: 1 + index }]));
      }
      await db
        .update(orders)
        .set({ status: 'cancelled' })
        .where(eq(orders.id, placed[0]!.order.id));
      // Another customer's order must not leak into Alice's totals.
      await createOrder(db, { ...tenant, customerId: await otherCustomerId() });

      const response = await read(app(), aliceId);
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      const text = await response.text();
      const detail = customerDirectoryDetailSchema.parse(JSON.parse(text));
      expect(detail).toMatchObject({
        customerId: aliceId,
        displayName: 'TEST-ONLY Alice',
        phoneLast4: '0100',
        channels: ['instagram', 'whatsapp'],
        tags: ['Early', 'VIP'],
      });
      const live = placed.slice(1);
      expect(detail.orders?.totalOrders).toBe(placed.length);
      expect(detail.orders?.totalSpentMinor).toBe(
        live.reduce((sum, entry) => sum + entry.order.totalMinor, 0)
      );
      expect(detail.orders?.currency).toBe('INR');
      expect(detail.orders?.recent).toHaveLength(CUSTOMER_DIRECTORY_RECENT_ORDERS_LIMIT);
      expect(detail.orders?.recent[0]?.orderId).toBe(placed.at(-1)!.order.id);
      for (const secret of [
        '+12025550100',
        'alice@example.test',
        'TEST-ONLY Location',
        'TEST-ONLY private note',
        'ship',
      ]) {
        expect(text).not.toContain(secret);
      }
      expect(Object.keys(detail)).not.toContain('outstandingMinor');
    });

    /** Inserts a second customer in the same tenant so order scoping can be proven. */
    async function otherCustomerId() {
      const [row] = await db
        .insert(customers)
        .values({ workspaceId: tenant.workspaceId, displayName: 'TEST-ONLY Other Buyer' })
        .returning({ id: customers.id });
      return row!.id;
    }

    it('returns an empty profile for a customer with no channels, tags or orders', async () => {
      const detail = await (await read(app(), aliceId)).json();
      expect(detail).toMatchObject({
        channels: [],
        tags: [],
        orders: { totalOrders: 0, totalSpentMinor: 0, recent: [] },
      });
    });

    it('withholds order data when the live role cannot read orders', async () => {
      await createOrder(db, { ...tenant, customerId: aliceId });
      mockDeniedPermissions.add('orders.read');
      const response = await read(app(), aliceId);
      expect(response.status).toBe(200);
      expect((await response.json()).orders).toBeNull();
    });

    it('is the same 404 for a missing, erased, malformed or other-tenant customer, never a 403 oracle', async () => {
      const server = app();
      const [erased] = await db
        .select({ id: customers.id })
        .from(customers)
        .where(sql`${customers.erasedAt} is not null`);
      const [foreign] = await db
        .select({ id: customers.id })
        .from(customers)
        .where(eq(customers.workspaceId, other.workspaceId));
      for (const id of [FOREIGN_ID, erased!.id, foreign!.id, 'not-a-uuid']) {
        const response = await read(server, id);
        expect(response.status).toBe(404);
        expect(await response.json()).toEqual({
          error: { code: 'not_found', message: 'Customer not found.' },
        });
      }
      expect((await read(server, aliceId, other.workspaceId)).status).toBe(404);
    });
  });

  describe('retained authorization', () => {
    it('refuses a stale membership claim, wrong session, cross-tenant member, removed member and inactive workspace', async () => {
      expect((await list(app({ memberId: other.memberId }))).status).toBe(403);
      expect((await read(app({ memberId: other.memberId }), aliceId)).status).toBe(403);
      expect((await list(app({ sessionId: randomUUID() }))).status).toBe(403);
      expect((await read(app({ sessionId: randomUUID() }), aliceId)).status).toBe(403);

      const retained = app();
      expect((await list(retained)).status).toBe(200);
      await db
        .update(workspaceMembers)
        .set({ removedAt: new Date() })
        .where(eq(workspaceMembers.id, tenant.memberId));
      expect((await list(retained)).status).toBe(403);
      expect((await read(retained, aliceId)).status).toBe(403);
      await db
        .update(workspaceMembers)
        .set({ removedAt: null })
        .where(eq(workspaceMembers.id, tenant.memberId));
      expect((await read(retained, aliceId)).status).toBe(200);
      await db
        .update(workspaces)
        .set({ status: WorkspaceStatus.DELETING })
        .where(eq(workspaces.id, tenant.workspaceId));
      expect((await list(retained)).status).toBe(403);
      expect((await read(retained, aliceId)).status).toBe(403);
    });

    it('refuses when the live role no longer grants the read permission despite a stale claim', async () => {
      const retained = app();
      expect((await list(retained)).status).toBe(200);
      mockDeniedPermissions.add('inbox.read' satisfies Permission);
      expect((await list(retained)).status).toBe(403);
      expect((await read(retained, aliceId)).status).toBe(403);
    });
  });

  describe('read-only', () => {
    it('changes no data, and offers no write route', async () => {
      const count = async () =>
        (
          await db.execute<{ total: string }>(sql`select (
          (select count(*) from customers) + (select count(*) from customer_tags) +
          (select count(*) from customer_notes) + (select count(*) from orders)
        )::text as total`)
        )[0]!.total;
      const before = await count();
      const server = app();
      await list(server, { search: 'Alice' });
      await read(server, aliceId);
      for (const method of ['PUT', 'PATCH', 'DELETE']) {
        const response = await server.request(`${BASE(tenant.workspaceId)}/${aliceId}`, {
          method,
          headers: { 'content-type': 'application/json' },
          body: method === 'DELETE' ? undefined : '{}',
        });
        expect(response.status).toBe(404);
      }
      expect(await count()).toBe(before);
    });
  });

  describe('Unicode limits that match the database', () => {
    const EMOJI_NAME = '😀'.repeat(CUSTOMER_DIRECTORY_NAME_MAX);
    const MALAYALAM_UNIT = 'അ';

    it('stores, lists, searches and reads a 120-code-point emoji name that is 240 UTF-16 units', async () => {
      expect(EMOJI_NAME.length).toBe(CUSTOMER_DIRECTORY_NAME_MAX * 2);
      const [row] = await db
        .insert(customers)
        .values({ workspaceId: tenant.workspaceId, displayName: EMOJI_NAME })
        .returning({ id: customers.id });
      await expect(
        db
          .insert(customers)
          .values({ workspaceId: tenant.workspaceId, displayName: EMOJI_NAME + '😀' })
      ).rejects.toThrow();
      const [tag] = await db
        .insert(tags)
        .values({ workspaceId: tenant.workspaceId, name: '🏷'.repeat(40), nameKey: 'emoji-tag' })
        .returning({ id: tags.id });
      await db
        .insert(customerTags)
        .values({ workspaceId: tenant.workspaceId, customerId: row!.id, tagId: tag!.id });

      const server = app();
      const listed = await list(server, { search: EMOJI_NAME });
      expect(listed.status).toBe(200);
      expect((await listed.json()).items).toEqual([
        { customerId: row!.id, displayName: EMOJI_NAME, phoneLast4: null },
      ]);
      const everyone = await list(server, {});
      expect(everyone.status).toBe(200);
      const detail = await read(server, row!.id);
      expect(detail.status).toBe(200);
      expect(customerDirectoryDetailSchema.parse(await detail.json())).toMatchObject({
        displayName: EMOJI_NAME,
        tags: ['🏷'.repeat(40)],
      });
      // One code point over the limit is refused even though it is only 242 UTF-16 units.
      expect((await list(server, { search: EMOJI_NAME + '😀' })).status).toBe(422);
      // Two emoji are 4 UTF-16 units but only 2 code points, below the 3-character minimum.
      expect((await list(server, { search: '😀😀' })).status).toBe(422);
      expect((await list(server, { search: '😀😀😀' })).status).toBe(200);
    });

    /** Inserts enough maximum-length names to need a second page, in a known sort order. */
    async function insertLongNames(unit: string, count: number) {
      await db.insert(customers).values(
        Array.from({ length: count }, (_, index) => ({
          workspaceId: tenant.workspaceId,
          displayName:
            unit.repeat(CUSTOMER_DIRECTORY_NAME_MAX - 1) + String.fromCharCode(97 + index),
        }))
      );
    }

    for (const [label, unit, maxCursorBytes] of [
      ['Malayalam (3-byte)', MALAYALAM_UNIT, 662],
      ['emoji (4-byte)', '😀', 662],
    ] as const) {
      it(`pages ${label} 120-code-point names with a bounded cursor, with no gap or repeat`, async () => {
        await insertLongNames(unit, CUSTOMER_DIRECTORY_PAGE_SIZE + 4);
        const server = app();
        const first = await (await list(server, { search: unit.repeat(5) })).json();
        expect(first.items).toHaveLength(CUSTOMER_DIRECTORY_PAGE_SIZE);
        expect(first.nextCursor.length).toBeLessThanOrEqual(maxCursorBytes);
        expect(first.nextCursor.length).toBeLessThanOrEqual(CUSTOMER_DIRECTORY_CURSOR_MAX_LENGTH);
        const secondResponse = await list(server, {
          search: unit.repeat(5),
          cursor: first.nextCursor,
        });
        expect(secondResponse.status).toBe(200);
        const second = await secondResponse.json();
        expect(second.items).toHaveLength(4);
        expect(second.nextCursor).toBeNull();
        const ids = [...first.items, ...second.items].map(
          (item: { customerId: string }) => item.customerId
        );
        expect(new Set(ids).size).toBe(CUSTOMER_DIRECTORY_PAGE_SIZE + 4);
      });
    }
  });

  describe('least authority for order data', () => {
    /** Reads the detail through the real service with an explicit request claim and the stored role. */
    function detailWith(permissions: Permission[]) {
      return getCustomerDirectoryDetail(db, {
        workspaceId: tenant.workspaceId,
        memberId: tenant.memberId,
        userId: tenant.userId,
        permissions,
        customerId: aliceId,
      });
    }

    it('returns order data only when the request claim and the stored role both grant orders.read', async () => {
      await createOrder(db, { ...tenant, customerId: aliceId });
      expect((await detailWith(['inbox.read', 'orders.read'])).orders?.totalOrders).toBe(1);
      expect((await detailWith(['inbox.read'])).orders).toBeNull();
    });

    it('keeps order data hidden for a narrow request claim even when the stored role was upgraded', async () => {
      await createOrder(db, { ...tenant, customerId: aliceId });
      await db
        .update(workspaceMembers)
        .set({ role: WorkspaceRole.ADMIN })
        .where(eq(workspaceMembers.id, tenant.memberId));
      expect((await detailWith(['inbox.read'])).orders).toBeNull();
      expect((await detailWith(['inbox.read', 'orders.read'])).orders?.totalOrders).toBe(1);
    });

    it('still refuses a request that lacks inbox.read however strong the stored role is', async () => {
      await expect(detailWith(['orders.read'])).rejects.toMatchObject({ kind: 'forbidden' });
    });
  });
});
