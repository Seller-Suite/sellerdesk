import { randomUUID } from 'node:crypto';

import { WorkspaceRole } from '@repo/contracts';
import { productVariants, products, workspaceMembers, type Database } from '@repo/database';
import { and, eq, sql } from 'drizzle-orm';
import { Hono } from 'hono';

import { createApp } from '../../src/app';
import { getOrder, listOrders } from '../../src/modules/orders/readOrders';
import { createOrderRoutes } from '../../src/modules/orders/routes';
import { adjustStock } from '../../src/modules/productManagement/adjustStock';
import { createProduct } from '../../src/modules/productManagement/createProduct';
import { catalogWritePolicy } from '../../src/modules/productManagement/policy';
import { createProductRoutes } from '../../src/modules/products/routes';
import { createOrder as insertOrder, orderTenant } from '../utils/orderFixtures';
import {
  addCatalogMember,
  catalogCounts,
  catalogTenant,
  createRequestCount,
  productBody,
  type CatalogActor,
} from '../utils/productFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';
import { UNUSED_FULFILMENT_STEPS } from '../utils/fulfilmentRouteStubs';

const ZERO_COUNTS = { products: 0, variants: 0, stockMovements: 0, orders: 0, auditEvents: 0 };
const USER_HEADER = 'x-test-user';

describe('product creation over HTTP (real Postgres)', () => {
  let test: TestDatabase;
  let db: Database;
  let tenant: CatalogActor;
  let other: CatalogActor;

  beforeAll(async () => {
    test = await createTestDatabase();
    db = test.db;
  });
  afterAll(async () => {
    await test?.dispose();
  });
  beforeEach(async () => {
    await test.truncateAll();
    tenant = await catalogTenant(db, WorkspaceRole.ADMIN);
    other = await catalogTenant(db, WorkspaceRole.OWNER);
  });

  /** Reads the caller's live membership the way the workspace router does: active rows only. */
  async function findLiveMembership(workspaceId: string, userId: string) {
    const [row] = await db
      .select({ memberId: workspaceMembers.id, role: workspaceMembers.role })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.userId, userId),
          sql`${workspaceMembers.removedAt} is null`
        )
      );
    return row ? { memberId: row.memberId, role: row.role as WorkspaceRole } : null;
  }

  /** Builds the composed app: real catalog routes and service over this database, order creation gated off. */
  function buildApp(
    createEnabled: boolean,
    findMembership: Parameters<typeof createProductRoutes>[0]['findMembership'] = findLiveMembership
  ) {
    const dependencies = {
      getSessionUser: async (headers: Headers) => {
        const id = headers.get(USER_HEADER);
        return id ? { id, name: 'Synthetic Seller', role: 'user' } : null;
      },
      findMembership,
    };
    return createApp({
      corsOrigins: [],
      authHandler: new Hono() as never,
      inboxRoutes: new Hono() as never,
      workspaceRoutes: new Hono() as never,
      orderRoutes: createOrderRoutes({
        ...UNUSED_FULFILMENT_STEPS,
        ...dependencies,
        createOrder: async () => {
          throw new Error('orders are never created here');
        },
        confirmOrder: async () => {
          throw new Error('orders are never confirmed here');
        },
        cancelOrder: async () => {
          throw new Error('orders are never cancelled here');
        },
        createEnabled: false,
        manualCreateEnabled: false,
        listOrders: (request) => listOrders(db, request),
        readOrder: (request) => getOrder(db, request),
      }),
      productRoutes: createProductRoutes({
        db,
        ...dependencies,
        createProduct: (request) => createProduct(db, request, catalogWritePolicy),
        adjustStock: (request) => adjustStock(db, request, catalogWritePolicy),
        createEnabled,
        stockAdjustEnabled: createEnabled,
      }),
    });
  }

  type App = ReturnType<typeof buildApp>;

  /** Posts a product body to a workspace as the given user. */
  function post(
    app: App,
    actor: CatalogActor,
    body: unknown,
    workspaceId = actor.workspaceId,
    key: string | null = randomUUID()
  ) {
    return app.request('/api/workspaces/' + workspaceId + '/products', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [USER_HEADER]: actor.userId,
        ...(key === null ? {} : { 'Idempotency-Key': key }),
      },
      body: JSON.stringify(body),
    });
  }

  /** Gets a catalog path as the given user. */
  function get(app: App, actor: CatalogActor, path: string, workspaceId = actor.workspaceId) {
    return app.request('/api/workspaces/' + workspaceId + '/products' + path, {
      headers: { [USER_HEADER]: actor.userId },
    });
  }

  describe('write gate', () => {
    it('answers 503 to an owner and an admin and writes nothing while the gate is off', async () => {
      const app = buildApp(false);
      const owner = await addCatalogMember(db, tenant.workspaceId, WorkspaceRole.OWNER);
      for (const actor of [tenant, owner]) {
        const response = await post(app, actor, productBody());
        expect(response.status).toBe(503);
        expect((await response.json()).error.code).toBe('service_unavailable');
      }
      expect(await catalogCounts(db)).toEqual(ZERO_COUNTS);
    });

    it('answers 403 to a moderator and an agent whether the gate is on or off, writing nothing', async () => {
      for (const role of [WorkspaceRole.MODERATOR, WorkspaceRole.AGENT]) {
        const actor = await addCatalogMember(db, tenant.workspaceId, role);
        for (const createEnabled of [true, false]) {
          expect((await post(buildApp(createEnabled), actor, productBody())).status).toBe(403);
        }
      }
      expect(await catalogCounts(db)).toEqual(ZERO_COUNTS);
    });

    it('lets the catalog read answer 200 and the order POST answer 503 in the same app', async () => {
      const app = buildApp(true);
      const catalog = await get(app, tenant, '');
      expect(catalog.status).toBe(200);
      expect(await catalog.json()).toEqual({ items: [], cursor: null });
      const order = await app.request('/api/workspaces/' + tenant.workspaceId + '/orders', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'Idempotency-Key': 'key-1',
          [USER_HEADER]: tenant.userId,
        },
        body: '{}',
      });
      expect(order.status).toBe(503);
      expect(await catalogCounts(db)).toEqual(ZERO_COUNTS);
    });
  });

  describe('whole app', () => {
    it('serves order list and detail, keeps order create and catalog create at 503, and mutates nothing', async () => {
      const seller = await orderTenant(db);
      const { order } = await insertOrder(db, seller);
      const member = { memberId: seller.memberId, role: WorkspaceRole.OWNER };
      const app = buildApp(false, async (workspaceId) =>
        workspaceId === seller.workspaceId ? member : null
      );
      // The caller is the member's own bound user: the catalog reads re-check that binding.
      const headers = { 'content-type': 'application/json', [USER_HEADER]: seller.userId };
      const base = '/api/workspaces/' + seller.workspaceId;
      const before = await catalogCounts(db);

      const orderList = await app.request(base + '/orders', { headers });
      expect(orderList.status).toBe(200);
      expect((await orderList.json()).items).toEqual([expect.objectContaining({ id: order.id })]);
      const orderDetail = await app.request(base + '/orders/' + order.id, { headers });
      expect(orderDetail.status).toBe(200);
      expect((await orderDetail.json()).order).toMatchObject({ id: order.id });
      expect((await app.request(base + '/orders/' + randomUUID(), { headers })).status).toBe(404);

      const orderCreate = await app.request(base + '/orders', {
        method: 'POST',
        headers: { ...headers, 'Idempotency-Key': 'whole-app-1' },
        body: '{}',
      });
      expect(orderCreate.status).toBe(503);

      const catalogList = await app.request(base + '/products', { headers });
      expect(catalogList.status).toBe(200);
      expect((await app.request(base + '/products/variants', { headers })).status).toBe(200);
      const catalogCreate = await app.request(base + '/products', {
        method: 'POST',
        headers: { ...headers, 'Idempotency-Key': 'whole-app-2' },
        body: JSON.stringify(productBody()),
      });
      expect(catalogCreate.status).toBe(503);
      expect((await catalogCreate.json()).error.code).toBe('service_unavailable');

      expect(await catalogCounts(db)).toEqual(before);
      const [stored] = await db
        .select()
        .from(productVariants)
        .where(eq(productVariants.id, seller.variantId));
      expect(stored).toMatchObject({ onHand: 10, reserved: 0 });
    });

    it('lets a member of another workspace read neither orders nor products of this one', async () => {
      const seller = await orderTenant(db);
      const { order } = await insertOrder(db, seller);
      const outsider = await orderTenant(db);
      const app = buildApp(true, async (workspaceId) =>
        workspaceId === outsider.workspaceId
          ? { memberId: outsider.memberId, role: WorkspaceRole.OWNER }
          : null
      );
      const headers = { [USER_HEADER]: randomUUID() };
      const base = '/api/workspaces/' + seller.workspaceId;
      for (const path of ['/orders', '/orders/' + order.id, '/products', '/products/variants']) {
        expect((await app.request(base + path, { headers })).status).toBe(404);
      }
    });
  });

  describe('creation', () => {
    it.each([WorkspaceRole.OWNER, WorkspaceRole.ADMIN])(
      'lets a %s create a product that the catalog read then lists, with zero stock',
      async (role) => {
        const app = buildApp(true);
        const actor = await addCatalogMember(db, tenant.workspaceId, role);
        const body = productBody();
        const response = await post(app, actor, body);
        expect(response.status).toBe(201);
        const { product } = await response.json();
        expect(product).toMatchObject({ name: 'Cotton kurta', currency: 'INR', version: 1 });
        expect(product.variants.map((variant: { stock: unknown }) => variant.stock)).toEqual([
          { onHand: 0, reserved: 0, available: 0 },
          { onHand: 0, reserved: 0, available: 0 },
        ]);

        const stored = await db.select().from(productVariants);
        expect(stored).toHaveLength(2);
        expect(stored.every((row) => row.workspaceId === tenant.workspaceId)).toBe(true);
        expect(stored.every((row) => row.onHand === 0 && row.reserved === 0)).toBe(true);
        expect(await catalogCounts(db)).toEqual({ ...ZERO_COUNTS, products: 1, variants: 2 });

        const listed = await (await get(app, tenant, '')).json();
        expect(listed.items).toEqual([expect.objectContaining({ id: product.id })]);
        const variants = await (await get(app, tenant, '/variants')).json();
        expect(variants.items).toHaveLength(2);
        expect(variants.items.every((item: { available: number }) => item.available === 0)).toBe(
          true
        );
      }
    );

    it('never returns the cost price, the workspace id or any internal column', async () => {
      const app = buildApp(true);
      const response = await post(app, tenant, productBody());
      const text = await response.text();
      expect(text).not.toContain('purchasePrice');
      expect(text).not.toContain('70000');
      expect(text).not.toContain('workspaceId');
      expect(text).not.toContain(tenant.workspaceId);
      const reads = [
        await (await get(app, tenant, '')).text(),
        await (await get(app, tenant, '/variants')).text(),
      ].join('');
      expect(reads).not.toContain('purchasePrice');
      expect(reads).not.toContain('70000');
    });

    it('refuses invalid bodies and server-owned fields with 422 and writes nothing', async () => {
      const app = buildApp(true);
      const bodies = [
        {},
        { ...productBody(), workspaceId: other.workspaceId },
        { name: 'Kurta', variants: [{ salePriceMinor: 100, onHand: 25 }] },
        { name: 'Kurta', variants: [{ salePriceMinor: -1 }] },
        { name: 'Kurta', variants: [{ salePriceMinor: 1.5 }] },
      ];
      for (const body of bodies) {
        expect((await post(app, tenant, body)).status).toBe(422);
      }
      expect(await catalogCounts(db)).toEqual(ZERO_COUNTS);
    });
  });

  describe('tenant isolation', () => {
    it('answers 404 to a member of another workspace and writes nothing', async () => {
      const app = buildApp(true);
      const response = await post(app, other, productBody(), tenant.workspaceId);
      expect(response.status).toBe(404);
      expect(await catalogCounts(db)).toEqual(ZERO_COUNTS);
    });

    it('answers 401 without a session and writes nothing', async () => {
      const app = buildApp(true);
      const response = await app.request('/api/workspaces/' + tenant.workspaceId + '/products', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(productBody()),
      });
      expect(response.status).toBe(401);
      expect(await catalogCounts(db)).toEqual(ZERO_COUNTS);
    });

    it('keeps each workspace its own catalog and lets both use the same SKU', async () => {
      const app = buildApp(true);
      const body = { name: 'Shared', variants: [{ sku: 'SHARED-1', salePriceMinor: 100 }] };
      expect((await post(app, tenant, body)).status).toBe(201);
      expect((await post(app, other, body)).status).toBe(201);
      const own = await (await get(app, tenant, '')).json();
      const theirs = await (await get(app, other, '')).json();
      expect(own.items).toHaveLength(1);
      expect(theirs.items).toHaveLength(1);
      expect(own.items[0].id).not.toBe(theirs.items[0].id);
      expect(await catalogCounts(db)).toMatchObject({ products: 2, variants: 2 });
    });

    it('refuses with 403 when the membership the route saw was removed or demoted before the write', async () => {
      const admin = await addCatalogMember(db, tenant.workspaceId, WorkspaceRole.ADMIN);
      const stale = buildApp(true, async (_workspaceId, userId) =>
        userId === admin.userId ? { memberId: admin.memberId, role: WorkspaceRole.ADMIN } : null
      );

      await db
        .update(workspaceMembers)
        .set({ role: WorkspaceRole.AGENT })
        .where(eq(workspaceMembers.id, admin.memberId));
      expect((await post(stale, admin, productBody())).status).toBe(403);

      await db
        .update(workspaceMembers)
        .set({ role: WorkspaceRole.ADMIN, removedAt: new Date() })
        .where(eq(workspaceMembers.id, admin.memberId));
      expect((await post(stale, admin, productBody())).status).toBe(403);
      expect(await catalogCounts(db)).toEqual(ZERO_COUNTS);
    });
  });

  describe('replay, conflict and atomicity', () => {
    it('answers a new key with the same SKU body with 409 sku_conflict and keeps exactly one product', async () => {
      const app = buildApp(true);
      const body = productBody();
      expect((await post(app, tenant, body)).status).toBe(201);
      const replay = await post(app, tenant, body);
      expect(replay.status).toBe(409);
      expect((await replay.clone().json()).error.code).toBe('sku_conflict');
      const error = (await replay.json()).error;
      expect(error.fields).toEqual({
        'variants.0.sku': expect.any(String),
        'variants.1.sku': expect.any(String),
      });
      expect(await catalogCounts(db)).toEqual({ ...ZERO_COUNTS, products: 1, variants: 2 });
    });

    it('rolls back the product and earlier variants when a later variant SKU is taken', async () => {
      const app = buildApp(true);
      await post(app, tenant, {
        name: 'Existing',
        variants: [{ sku: 'TAKEN', salePriceMinor: 1 }],
      });
      const before = await catalogCounts(db);
      const response = await post(app, tenant, {
        name: 'Fresh',
        variants: [
          { label: 'A', sku: 'FRESH-A', salePriceMinor: 100 },
          { label: 'B', sku: 'TAKEN', salePriceMinor: 200 },
        ],
      });
      expect(response.status).toBe(409);
      expect((await response.json()).error.fields).toEqual({
        'variants.1.sku': expect.any(String),
      });
      expect(await catalogCounts(db)).toEqual(before);
      expect(await db.select().from(products).where(eq(products.name, 'Fresh'))).toHaveLength(0);
    });

    it('rolls back everything and leaks nothing when the database fails after the product insert', async () => {
      await db.execute(
        sql.raw(`
          create function pg_temp_fail_variant() returns trigger language plpgsql as $$
          begin
            if new.sku = 'BOOM-SKU' then raise exception 'secret internal detail'; end if;
            return new;
          end $$;
        `)
      );
      await db.execute(
        sql.raw(`
          create trigger fail_variant before insert on product_variants
          for each row execute function pg_temp_fail_variant();
        `)
      );
      const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        const response = await post(buildApp(true), tenant, {
          name: 'Doomed',
          variants: [
            { label: 'A', sku: 'OK-SKU', salePriceMinor: 100 },
            { label: 'B', sku: 'BOOM-SKU', salePriceMinor: 200 },
          ],
        });
        expect(response.status).toBe(500);
        const text = await response.text();
        expect(JSON.parse(text).error.code).toBe('internal_error');
        expect(text).not.toContain('secret');
        expect(text).not.toContain('product_variants');
      } finally {
        spy.mockRestore();
        await db.execute(sql.raw('drop trigger fail_variant on product_variants'));
        await db.execute(sql.raw('drop function pg_temp_fail_variant()'));
      }
      expect(await catalogCounts(db)).toEqual(ZERO_COUNTS);
    });
  });

  describe('idempotency', () => {
    const SKU_LESS = { name: 'Gift wrap', variants: [{ salePriceMinor: 2000 }] };

    it('answers 201 then 200 with the identical product for an exact SKU-less retry', async () => {
      const app = buildApp(true);
      const first = await post(app, tenant, SKU_LESS, tenant.workspaceId, 'gift-1');
      const second = await post(app, tenant, SKU_LESS, tenant.workspaceId, 'gift-1');
      expect(first.status).toBe(201);
      expect(second.status).toBe(200);
      expect(await second.json()).toEqual(await first.json());
      expect(await catalogCounts(db)).toEqual({ ...ZERO_COUNTS, products: 1, variants: 1 });
      expect(await createRequestCount(db)).toBe(1);
    });

    it('answers 200, not sku_conflict, to a retry of a SKU body under the same key', async () => {
      const app = buildApp(true);
      const body = productBody();
      expect((await post(app, tenant, body, tenant.workspaceId, 'sku-1')).status).toBe(201);
      expect((await post(app, tenant, body, tenant.workspaceId, 'sku-1')).status).toBe(200);
      expect(await catalogCounts(db)).toEqual({ ...ZERO_COUNTS, products: 1, variants: 2 });
    });

    it('answers 409 idempotency_conflict for the same key with another body or another member', async () => {
      const app = buildApp(true);
      await post(app, tenant, SKU_LESS, tenant.workspaceId, 'gift-1');
      const changed = await post(
        app,
        tenant,
        { ...SKU_LESS, name: 'Gift bag' },
        tenant.workspaceId,
        'gift-1'
      );
      expect(changed.status).toBe(409);
      expect((await changed.json()).error.code).toBe('idempotency_conflict');
      const owner = await addCatalogMember(db, tenant.workspaceId, WorkspaceRole.OWNER);
      const member = await post(app, owner, SKU_LESS, tenant.workspaceId, 'gift-1');
      expect(member.status).toBe(409);
      expect((await member.json()).error.code).toBe('idempotency_conflict');
      expect(await catalogCounts(db)).toEqual({ ...ZERO_COUNTS, products: 1, variants: 1 });
    });

    it('keeps the same key in two workspaces apart', async () => {
      const app = buildApp(true);
      const first = await post(app, tenant, SKU_LESS, tenant.workspaceId, 'gift-1');
      const second = await post(app, other, SKU_LESS, other.workspaceId, 'gift-1');
      expect([first.status, second.status]).toEqual([201, 201]);
      expect((await post(app, other, SKU_LESS, tenant.workspaceId, 'gift-1')).status).toBe(404);
      expect(await createRequestCount(db)).toBe(2);
    });

    it.each([
      ['missing', null],
      ['empty', ''],
      ['containing a space', 'two words'],
      ['over 128 characters', 'k'.repeat(129)],
    ])('answers 422 for a %s key and writes nothing', async (_label, key) => {
      const app = buildApp(true);
      const response = await post(app, tenant, SKU_LESS, tenant.workspaceId, key);
      expect(response.status).toBe(422);
      const error = (await response.json()).error;
      expect(error.code).toBe('validation_failed');
      expect(Object.keys(error.fields)).toEqual(['Idempotency-Key']);
      expect(await catalogCounts(db)).toEqual(ZERO_COUNTS);
      expect(await createRequestCount(db)).toBe(0);
    });

    it('checks the key only after authentication, membership, permission and the gate', async () => {
      const anonymous = await buildApp(true).request(
        '/api/workspaces/' + tenant.workspaceId + '/products',
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }
      );
      expect(anonymous.status).toBe(401);
      expect((await post(buildApp(true), other, SKU_LESS, tenant.workspaceId, null)).status).toBe(
        404
      );
      const agent = await addCatalogMember(db, tenant.workspaceId, WorkspaceRole.AGENT);
      for (const createEnabled of [true, false]) {
        expect(
          (await post(buildApp(createEnabled), agent, SKU_LESS, tenant.workspaceId, null)).status
        ).toBe(403);
      }
      expect((await post(buildApp(false), tenant, SKU_LESS, tenant.workspaceId, null)).status).toBe(
        503
      );
      expect((await post(buildApp(true), tenant, SKU_LESS, tenant.workspaceId, null)).status).toBe(
        422
      );
      expect(await catalogCounts(db)).toEqual(ZERO_COUNTS);
      expect(await createRequestCount(db)).toBe(0);
    });

    it('writes nothing while the gate is off, even for a valid key and a replayable request', async () => {
      await post(buildApp(true), tenant, SKU_LESS, tenant.workspaceId, 'gift-1');
      const before = await catalogCounts(db);
      const response = await post(buildApp(false), tenant, SKU_LESS, tenant.workspaceId, 'gift-1');
      expect(response.status).toBe(503);
      expect(await catalogCounts(db)).toEqual(before);
      expect(await createRequestCount(db)).toBe(1);
    });

    it('refuses a replay with 403 once the member was removed or demoted, returning nothing', async () => {
      const admin = await addCatalogMember(db, tenant.workspaceId, WorkspaceRole.ADMIN);
      const stale = buildApp(true, async (_workspaceId, userId) =>
        userId === admin.userId ? { memberId: admin.memberId, role: WorkspaceRole.ADMIN } : null
      );
      expect((await post(stale, admin, SKU_LESS, admin.workspaceId, 'gift-1')).status).toBe(201);

      await db
        .update(workspaceMembers)
        .set({ role: WorkspaceRole.AGENT })
        .where(eq(workspaceMembers.id, admin.memberId));
      const demoted = await post(stale, admin, SKU_LESS, admin.workspaceId, 'gift-1');
      expect(demoted.status).toBe(403);
      expect(JSON.stringify(await demoted.json())).not.toContain('Gift wrap');

      await db
        .update(workspaceMembers)
        .set({ role: WorkspaceRole.ADMIN, removedAt: new Date() })
        .where(eq(workspaceMembers.id, admin.memberId));
      expect((await post(stale, admin, SKU_LESS, admin.workspaceId, 'gift-1')).status).toBe(403);
      expect(await catalogCounts(db)).toEqual({ ...ZERO_COUNTS, products: 1, variants: 1 });
    });

    it('answers many concurrent retries of one key with one 201 and the rest 200', async () => {
      const app = buildApp(true);
      const responses = await Promise.all(
        Array.from({ length: 8 }, () => post(app, tenant, SKU_LESS, tenant.workspaceId, 'race-1'))
      );
      expect(responses.map((response) => response.status).sort()).toEqual([
        200, 200, 200, 200, 200, 200, 200, 201,
      ]);
      const ids = await Promise.all(
        responses.map(async (response) => (await response.json()).product.id)
      );
      expect(new Set(ids).size).toBe(1);
      expect(await catalogCounts(db)).toEqual({ ...ZERO_COUNTS, products: 1, variants: 1 });
    });

    it('leaves the catalog reads, the order reads and the independent order gate unchanged', async () => {
      const app = buildApp(true);
      const headers = {
        'content-type': 'application/json',
        [USER_HEADER]: tenant.userId,
        'Idempotency-Key': 'shared-key',
      };
      const base = '/api/workspaces/' + tenant.workspaceId;
      const created = await app.request(base + '/products', {
        method: 'POST',
        headers,
        body: JSON.stringify(SKU_LESS),
      });
      expect(created.status).toBe(201);
      const orderPost = await app.request(base + '/orders', {
        method: 'POST',
        headers,
        body: '{}',
      });
      expect(orderPost.status).toBe(503);
      const listed = await (await get(app, tenant, '')).json();
      expect(listed.items.map((item: { name: string }) => item.name)).toEqual(['Gift wrap']);
      expect(JSON.stringify(listed)).not.toContain('requestHash');
      expect(JSON.stringify(listed)).not.toContain('shared-key');
      expect((await get(app, tenant, '/variants')).status).toBe(200);
      const orders = await app.request(base + '/orders', { headers });
      expect(orders.status).toBe(200);
      expect((await orders.json()).items).toEqual([]);
      expect(await catalogCounts(db)).toEqual({ ...ZERO_COUNTS, products: 1, variants: 1 });
    });
  });

  describe('concurrency', () => {
    it('lets exactly one of many concurrent creates with the same SKU win', async () => {
      const app = buildApp(true);
      const owner = await addCatalogMember(db, tenant.workspaceId, WorkspaceRole.OWNER);
      const body = { name: 'Race', variants: [{ sku: 'RACE-1', salePriceMinor: 500 }] };
      const responses = await Promise.all(
        Array.from({ length: 8 }, (_, index) => post(app, index % 2 === 0 ? tenant : owner, body))
      );
      const statuses = responses.map((response) => response.status).sort();
      expect(statuses).toEqual([201, 409, 409, 409, 409, 409, 409, 409]);
      expect(await catalogCounts(db)).toEqual({ ...ZERO_COUNTS, products: 1, variants: 1 });
    });

    it('creates every product when concurrent requests use different SKUs', async () => {
      const app = buildApp(true);
      const responses = await Promise.all(
        Array.from({ length: 6 }, () =>
          post(app, tenant, {
            name: 'Parallel',
            variants: [{ sku: 'PAR-' + randomUUID().slice(0, 8), salePriceMinor: 100 }],
          })
        )
      );
      expect(responses.map((response) => response.status)).toEqual(Array(6).fill(201));
      expect(await catalogCounts(db)).toEqual({ ...ZERO_COUNTS, products: 6, variants: 6 });
    });
  });
});
