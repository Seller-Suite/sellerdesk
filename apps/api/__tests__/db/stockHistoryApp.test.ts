import {
  STOCK_HISTORY_CURSOR_MESSAGE,
  WorkspaceRole,
  WorkspaceStatus,
  stockHistoryResponseSchema,
  type StockHistoryResponse,
} from '@repo/contracts';
import {
  productVariants,
  stockMovements,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { count, eq, inArray } from 'drizzle-orm';
import { Hono } from 'hono';
import { hc } from 'hono/client';

import { createApp } from '../../src/app';
import { createInventoryRoutes } from '../../src/modules/inventory/routes';
import { readStockHistory } from '../../src/modules/inventory/readStockHistory';
import { createWorkspacesDependencies } from '../../src/modules/workspaces/utils';
import type { AppType } from '../../src/types';
import { createOrder, orderTenant, type OrderTenant } from '../utils/orderFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

const T0 = Date.UTC(2026, 0, 1, 0, 0, 0);
const at = (minutes: number) => new Date(T0 + minutes * 60_000);
const SESSION_HEADER = 'x-test-user-id';
const NO_STORE = 'private, no-store';

describe('stock movement history through the composed app (real Postgres)', () => {
  let test: TestDatabase;
  let db: Database;
  let tenant: OrderTenant;
  let other: OrderTenant;
  let tenantUserId: string;
  let otherUserId: string;
  let secondVariantId: string;
  let ids: string[];

  beforeAll(async () => {
    test = await createTestDatabase();
    db = test.db;
  });
  afterAll(async () => {
    await test?.dispose();
  });

  /** The account that holds a membership row. */
  async function userIdOf(memberId: string) {
    const [row] = await db
      .select({ userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .where(eq(workspaceMembers.id, memberId));
    return row!.userId!;
  }

  /** Sets the stored role of the tenant's member, which the real membership lookup reads. */
  async function setStoredRole(role: WorkspaceRole) {
    await db
      .update(workspaceMembers)
      .set({ role })
      .where(inArray(workspaceMembers.id, [tenant.memberId, other.memberId]));
  }

  /** Builds the real app: real membership lookup and reader, a session taken from a test header. */
  function buildApp() {
    const dependencies = createWorkspacesDependencies(db, async (headers) => {
      const id = headers.get(SESSION_HEADER);
      return id ? { id, name: 'Session User', role: 'user' } : null;
    });
    return createApp({
      corsOrigins: [],
      authHandler: new Hono() as never,
      inboxRoutes: new Hono() as never,
      productRoutes: new Hono() as never,
      workspaceRoutes: new Hono() as never,
      inventoryRoutes: createInventoryRoutes({
        getSessionUser: dependencies.getSessionUser,
        findMembership: dependencies.findMembership,
        readStockHistory: (request) => readStockHistory(db, request),
      }),
    });
  }

  let app: ReturnType<typeof buildApp>;

  /** The typed client over the composed app, signed in as the given user (or nobody). */
  function client(userId: string | null = tenantUserId) {
    return hc<AppType>('http://api.test', {
      fetch: (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        if (userId) {
          request.headers.set(SESSION_HEADER, userId);
        }
        return Promise.resolve(app.fetch(request));
      },
    });
  }

  /** Reads one page through the typed client. */
  function page(
    query: Record<string, string> = {},
    { workspaceId = tenant.workspaceId, userId = tenantUserId as string | null } = {}
  ) {
    return client(userId).api.workspaces[':workspaceId'].inventory['stock-movements'].$get({
      param: { workspaceId },
      query,
    });
  }

  /** The error body of a refusal, which must be uncacheable and free of ledger data. */
  async function expectRefusal(response: Response, status: number) {
    expect(response.status).toBe(status);
    expect(response.headers.get('cache-control')).toBe(NO_STORE);
    const text = await response.text();
    expect(text).not.toMatch(/Opening count|Found stock|OTHER-TENANT|"items"/);
    return JSON.parse(text) as { error: { code: string; fields?: Record<string, string> } };
  }

  beforeEach(async () => {
    await test.truncateAll();
    tenant = await orderTenant(db);
    other = await orderTenant(db);
    tenantUserId = await userIdOf(tenant.memberId);
    otherUserId = await userIdOf(other.memberId);
    const created = await createOrder(db, tenant, [{ quantity: 2 }]);
    const itemId = created.items[0]!.id;
    const [secondVariant] = await db
      .select()
      .from(productVariants)
      .where(eq(productVariants.id, tenant.variantId));
    const [scarf] = await db
      .insert(productVariants)
      .values({
        workspaceId: tenant.workspaceId,
        productId: secondVariant!.productId,
        sku: 'SCF-1',
        label: 'Red',
        salePriceMinor: 5000,
        taxBasisPoints: 0,
        onHand: 0,
      })
      .returning();
    secondVariantId = scarf!.id;

    await db.insert(stockMovements).values({
      workspaceId: other.workspaceId,
      variantId: other.variantId,
      kind: 'adjustment',
      quantity: 99,
      reason: 'OTHER-TENANT-SECRET',
      createdByMemberId: other.memberId,
      createdAt: at(5),
    });
    const inserted = await db
      .insert(stockMovements)
      .values([
        {
          workspaceId: tenant.workspaceId,
          variantId: tenant.variantId,
          kind: 'adjustment',
          quantity: 20,
          reason: 'Opening count',
          createdByMemberId: tenant.memberId,
          createdAt: at(0),
        },
        {
          workspaceId: tenant.workspaceId,
          variantId: tenant.variantId,
          orderItemId: itemId,
          kind: 'reserve',
          quantity: 2,
          createdAt: at(10),
        },
        {
          workspaceId: tenant.workspaceId,
          variantId: tenant.variantId,
          orderItemId: itemId,
          kind: 'deduct',
          quantity: 2,
          createdAt: at(20),
        },
        {
          workspaceId: tenant.workspaceId,
          variantId: secondVariantId,
          kind: 'adjustment',
          quantity: 5,
          reason: 'Found stock',
          createdByMemberId: tenant.memberId,
          createdAt: at(30),
        },
        {
          workspaceId: tenant.workspaceId,
          variantId: secondVariantId,
          kind: 'adjustment',
          quantity: -1,
          reason: 'Unattributed',
          createdAt: at(30),
        },
      ])
      .returning({ id: stockMovements.id });
    ids = inserted.map((row) => row.id);
    await setStoredRole(WorkspaceRole.ADMIN);
    app = buildApp();
  });

  it('serves the typed client the contract page: exact deltas, no balances, private and uncacheable', async () => {
    const response = await page();
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe(NO_STORE);
    expect(response.headers.get('x-request-id')).toBeTruthy();
    const body = stockHistoryResponseSchema.parse(await response.json());
    expect(body.items).toHaveLength(5);
    expect(body.nextCursor).toBeNull();
    expect(body.access).toEqual({ order: true, actor: true, note: true });
    const byId = new Map(body.items.map((item) => [item.id, item]));
    expect(byId.get(ids[1]!)).toMatchObject({
      kind: 'reserve',
      onHandDelta: 0,
      reservedDelta: 2,
      availableDelta: -2,
      order: { orderNumber: expect.any(String) },
    });
    expect(byId.get(ids[2]!)).toMatchObject({ onHandDelta: -2, reservedDelta: -2 });
    for (const item of body.items) {
      expect(item.availableBefore).toBeNull();
      expect(item.availableAfter).toBeNull();
    }
    expect(JSON.stringify(body)).not.toContain('OTHER-TENANT-SECRET');
  });

  it('walks every row exactly once with the opaque cursor, including rows that share a timestamp', async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const response = await page({ limit: '2', ...(cursor ? { cursor } : {}) });
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe(NO_STORE);
      const body = stockHistoryResponseSchema.parse(await response.json());
      expect(body.items.length).toBeLessThanOrEqual(2);
      seen.push(...body.items.map((item) => item.id));
      cursor = body.nextCursor ?? undefined;
      pages += 1;
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect(new Set(seen).size).toBe(5);
    expect([...seen].sort()).toEqual([...ids].sort());
  });

  it('walks tied timestamps in exact descending UUID order within combined product, variant and time filters', async () => {
    const [variant] = await db
      .select({ productId: productVariants.productId })
      .from(productVariants)
      .where(eq(productVariants.id, secondVariantId));
    const [included] = await db
      .insert(stockMovements)
      .values([
        {
          workspaceId: tenant.workspaceId,
          variantId: secondVariantId,
          kind: 'adjustment',
          quantity: 1,
          reason: 'Inclusive lower bound',
          createdAt: at(29),
        },
        {
          workspaceId: tenant.workspaceId,
          variantId: secondVariantId,
          kind: 'adjustment',
          quantity: 1,
          reason: 'Excluded upper bound',
          createdAt: at(32),
        },
        {
          workspaceId: tenant.workspaceId,
          variantId: secondVariantId,
          kind: 'adjustment',
          quantity: 1,
          reason: 'Outside lower bound',
          createdAt: at(28),
        },
        {
          workspaceId: tenant.workspaceId,
          variantId: tenant.variantId,
          kind: 'adjustment',
          quantity: 1,
          reason: 'Other variant',
          createdAt: at(30),
        },
        {
          workspaceId: other.workspaceId,
          variantId: other.variantId,
          kind: 'adjustment',
          quantity: 1,
          reason: 'OTHER-TENANT-SECRET',
          createdAt: at(30),
        },
      ])
      .returning({ id: stockMovements.id });
    const filters = {
      productId: variant!.productId,
      variantId: secondVariantId,
      from: at(29).toISOString(),
      to: at(32).toISOString(),
      limit: '1',
    };
    // Equal millisecond anchors must descend by UUID, then seek into strictly older rows.
    const expected = [ids[3]!, ids[4]!].sort().reverse().concat(included!.id);
    let cursor: string | undefined;
    const seen: string[] = [];
    for (let i = 0; i < expected.length; i++) {
      const response = await page({ ...filters, ...(cursor ? { cursor } : {}) });
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe(NO_STORE);
      const text = await response.text();
      expect(text).not.toMatch(
        /OTHER-TENANT|Excluded upper bound|Outside lower bound|Other variant/
      );
      const body = stockHistoryResponseSchema.parse(JSON.parse(text));
      expect(body.items).toHaveLength(1);
      expect(body.items[0]!.variant.id).toBe(secondVariantId);
      expect(body.items[0]!.variant.productId).toBe(variant!.productId);
      seen.push(body.items[0]!.id);
      if (i < expected.length - 1) {
        expect(body.nextCursor).not.toBeNull();
        cursor = body.nextCursor!;
      } else {
        expect(body.nextCursor).toBeNull();
      }
    }
    expect(seen).toEqual(expected);
    expect(new Set(seen).size).toBe(expected.length);
    // A matching variant and time window cannot bypass the conjunctive product filter.
    const mismatched = await page({ ...filters, productId: other.productId });
    expect(mismatched.status).toBe(200);
    const empty = stockHistoryResponseSchema.parse(await mismatched.json());
    expect(empty.items).toEqual([]);
    expect(empty.nextCursor).toBeNull();
  });

  it('keeps a later page stable when a newer movement arrives between requests', async () => {
    const first = stockHistoryResponseSchema.parse(await (await page({ limit: '2' })).json());
    const before = await (await page({ limit: '2', cursor: first.nextCursor! })).json();
    await db.insert(stockMovements).values({
      workspaceId: tenant.workspaceId,
      variantId: tenant.variantId,
      kind: 'adjustment',
      quantity: 1,
      reason: 'Late arrival',
      createdAt: at(90),
    });
    const after = await (await page({ limit: '2', cursor: first.nextCursor! })).json();
    expect(after).toEqual(before);
  });

  it('applies product, variant and date filters, and an empty result is a normal page', async () => {
    const scarf = stockHistoryResponseSchema.parse(
      await (await page({ variantId: secondVariantId.toUpperCase() })).json()
    );
    expect(scarf.items).toHaveLength(2);
    expect(scarf.items.every((item) => item.variant.id === secondVariantId)).toBe(true);
    const window = stockHistoryResponseSchema.parse(
      await (await page({ from: at(10).toISOString(), to: at(30).toISOString() })).json()
    );
    expect(window.items.map((item) => item.id)).toEqual([ids[2], ids[1]]);
    const empty = await page({ to: at(0).toISOString() });
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({
      items: [],
      nextCursor: null,
      access: { order: true, actor: true, note: true },
    });
    const otherVariant = await page({ variantId: other.variantId });
    expect(((await otherVariant.json()) as StockHistoryResponse).items).toEqual([]);
  });

  describe('permissions by stored role', () => {
    it.each([
      [WorkspaceRole.OWNER, true],
      [WorkspaceRole.ADMIN, true],
      [WorkspaceRole.MODERATOR, false],
      [WorkspaceRole.AGENT, false],
    ])('a %s sees notes: %s, and the flag matches the data', async (role, canSeeNotes) => {
      await setStoredRole(role);
      const response = await page();
      expect(response.status).toBe(200);
      const text = await response.text();
      const body = stockHistoryResponseSchema.parse(JSON.parse(text));
      expect(body.access.note).toBe(canSeeNotes);
      const opening = body.items.find((item) => item.id === ids[0])!;
      expect(opening.note).toBe(canSeeNotes ? 'Opening count' : null);
      if (!canSeeNotes) {
        expect(text).not.toMatch(/Opening count|Found stock/);
      }
    });

    it('shows null for each optional field the ledger row lacks, with the access flags unchanged', async () => {
      const body = stockHistoryResponseSchema.parse(await (await page()).json());
      const unattributed = body.items.find((item) => item.id === ids[4])!;
      expect(unattributed).toMatchObject({ order: null, actor: null, note: 'Unattributed' });
      const reserve = body.items.find((item) => item.id === ids[1])!;
      expect(reserve).toMatchObject({ actor: null, note: null });
      expect(reserve.order).not.toBeNull();
      expect(body.access).toEqual({ order: true, actor: true, note: true });
    });
  });

  describe('wrong or missing session', () => {
    it('answers 401 with no session', async () => {
      const body = await expectRefusal(await page({}, { userId: null }), 401);
      expect(body.error.code).toBe('unauthorized');
    });

    it("answers 404 when another tenant's user asks for this workspace", async () => {
      const body = await expectRefusal(await page({}, { userId: otherUserId }), 404);
      expect(body.error.code).toBe('workspace_not_found');
    });

    it('answers 404 for a user id that belongs to nobody', async () => {
      await expectRefusal(await page({}, { userId: '00000000-0000-4000-8000-000000000000' }), 404);
    });

    it('answers 404 for a workspace that does not exist and for a malformed workspace id', async () => {
      await expectRefusal(
        await page({}, { workspaceId: '00000000-0000-4000-8000-000000000000' }),
        404
      );
      await expectRefusal(await page({}, { workspaceId: 'nope' }), 404);
    });

    it('answers 404 once the member is removed or the workspace is being deleted', async () => {
      await db
        .update(workspaces)
        .set({ status: WorkspaceStatus.DELETING })
        .where(eq(workspaces.id, tenant.workspaceId));
      await expectRefusal(await page(), 404);
      await db
        .update(workspaces)
        .set({ status: WorkspaceStatus.ACTIVE })
        .where(eq(workspaces.id, tenant.workspaceId));
      await db
        .update(workspaceMembers)
        .set({ removedAt: new Date() })
        .where(eq(workspaceMembers.id, tenant.memberId));
      await expectRefusal(await page(), 404);
    });

    it('cannot read the other tenant by naming its workspace with this tenant user', async () => {
      await expectRefusal(await page({}, { workspaceId: other.workspaceId }), 404);
    });
  });

  describe('cursor binding', () => {
    it('is refused with 422 and one generic message when any filter differs', async () => {
      const first = stockHistoryResponseSchema.parse(await (await page({ limit: '1' })).json());
      const token = first.nextCursor!;
      const different: Record<string, string>[] = [
        { limit: '1', cursor: token, variantId: tenant.variantId },
        { limit: '1', cursor: token, productId: tenant.productId },
        { limit: '1', cursor: token, from: at(0).toISOString() },
        { limit: '1', cursor: token, to: at(100).toISOString() },
      ];
      for (const query of different) {
        const body = await expectRefusal(await page(query), 422);
        expect(body.error.code).toBe('validation_failed');
        expect(body.error.fields).toEqual({ cursor: STOCK_HISTORY_CURSOR_MESSAGE });
      }
      const filtered = { limit: '1', variantId: tenant.variantId };
      const filteredToken = stockHistoryResponseSchema.parse(
        await (await page(filtered)).json()
      ).nextCursor!;
      expect((await page({ ...filtered, cursor: filteredToken })).status).toBe(200);
      await expectRefusal(await page({ limit: '1', cursor: filteredToken }), 422);
    });

    it('is refused when altered, truncated, forged or not a token at all', async () => {
      const token = stockHistoryResponseSchema.parse(
        await (await page({ limit: '1' })).json()
      ).nextCursor!;
      const swapped = Buffer.from(
        Buffer.from(token, 'base64url')
          .toString('utf8')
          .replace(/\|[0-9a-f-]{36}\|/, `|${ids[0]}|`),
        'utf8'
      ).toString('base64url');
      for (const cursor of [`${token}x`, token.slice(0, -2), swapped, ids[0]!, 'not a token']) {
        const body = await expectRefusal(await page({ limit: '1', cursor }), 422);
        expect(body.error.fields).toEqual({ cursor: STOCK_HISTORY_CURSOR_MESSAGE });
      }
    });

    it('refuses a token issued for another workspace even for a user who belongs to both', async () => {
      await db.insert(workspaceMembers).values({
        workspaceId: other.workspaceId,
        displayName: 'Dual member',
        role: WorkspaceRole.ADMIN,
        userId: tenantUserId,
        joinedAt: new Date(0),
      });
      const mine = stockHistoryResponseSchema.parse(
        await (await page({ limit: '1' })).json()
      ).nextCursor!;
      const theirs = stockHistoryResponseSchema.parse(
        await (await page({ limit: '1' }, { workspaceId: other.workspaceId })).json()
      );
      expect(theirs.items).toHaveLength(1);
      expect(theirs.items[0]!.note).toBe('OTHER-TENANT-SECRET');

      const replayed = await page({ limit: '1', cursor: mine }, { workspaceId: other.workspaceId });
      expect(replayed.status).toBe(422);
      expect(replayed.headers.get('cache-control')).toBe(NO_STORE);
      expect(await replayed.text()).not.toMatch(/OTHER-TENANT-SECRET|"items"/);
    });

    it('answers 404, not 422, when a token is replayed in a workspace the user does not belong to', async () => {
      const mine = stockHistoryResponseSchema.parse(
        await (await page({ limit: '1' })).json()
      ).nextCursor!;
      await expectRefusal(
        await page({ limit: '1', cursor: mine }, { workspaceId: other.workspaceId }),
        404
      );
    });
  });

  describe('query validation', () => {
    it.each([
      ['limit zero', { limit: '0' }, 'limit'],
      ['limit over the maximum', { limit: '101' }, 'limit'],
      ['limit not a number', { limit: 'ten' }, 'limit'],
      ['product id not a uuid', { productId: 'nope' }, 'productId'],
      ['variant id not a uuid', { variantId: '123' }, 'variantId'],
      ['start not a date', { from: 'yesterday' }, 'from'],
      ['finer than a millisecond', { to: '2026-01-01T00:00:00.1234Z' }, 'to'],
      ['start after end', { from: at(10).toISOString(), to: at(5).toISOString() }, 'from'],
      ['an unknown filter', { workspaceId: 'x' }, ''],
      ['a cursor with a space', { cursor: 'has space' }, 'cursor'],
    ])('answers 422 for %s and reads nothing', async (_label, query, field) => {
      const body = await expectRefusal(await page(query), 422);
      expect(body.error.code).toBe('validation_failed');
      if (field) {
        expect(Object.keys(body.error.fields ?? {})).toContain(field);
      }
    });
  });

  describe('read-only', () => {
    it('has no write path and changes nothing', async () => {
      const snapshot = async () => ({
        movements: (await db.select({ total: count() }).from(stockMovements))[0]!.total,
        variants: await db.select().from(productVariants).orderBy(productVariants.id),
      });
      const before = await snapshot();
      await page();
      await page({ limit: '1' });
      const path = `/api/workspaces/${tenant.workspaceId}/inventory/stock-movements`;
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        const response = await app.request(path, {
          method,
          headers: { [SESSION_HEADER]: tenantUserId, 'content-type': 'application/json' },
          body: JSON.stringify({ quantity: 1 }),
        });
        expect([404, 405]).toContain(response.status);
        expect(response.headers.get('cache-control')).toBe(NO_STORE);
      }
      await expect(snapshot()).resolves.toEqual(before);
    });
  });
});
