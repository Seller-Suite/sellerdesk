import { WorkspaceRole } from '@repo/contracts';
import { productVariants, products } from '@repo/database';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';

import { createProductRoutes } from '../../src/modules/products/routes';
import { orderTenant } from '../utils/orderFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

describe('active tenant catalog HTTP reads', () => {
  let test: TestDatabase;
  beforeAll(async () => {
    test = await createTestDatabase();
  });
  afterAll(async () => {
    await test?.dispose();
  });

  it('scopes search and pagination, excludes archived products/variants and never exposes costs', async () => {
    const { db } = test;
    const own = await orderTenant(db);
    const other = await orderTenant(db);
    await db
      .update(productVariants)
      .set({ purchasePriceMinor: 2000, reserved: 3 })
      .where(eq(productVariants.id, own.variantId));
    const [active] = await db
      .insert(products)
      .values({ workspaceId: own.workspaceId, name: '100% Cotton' })
      .returning();
    const [archived] = await db
      .insert(products)
      .values({ workspaceId: own.workspaceId, name: 'Archived', status: 'archived' })
      .returning();
    await db.insert(productVariants).values([
      { workspaceId: own.workspaceId, productId: active!.id, salePriceMinor: 50, sku: 'NEW-SKU' },
      {
        workspaceId: own.workspaceId,
        productId: active!.id,
        salePriceMinor: 60,
        status: 'archived',
      },
      { workspaceId: own.workspaceId, productId: archived!.id, salePriceMinor: 70 },
    ]);
    const app = new Hono().route(
      '/',
      createProductRoutes({
        db,
        getSessionUser: async (headers) =>
          headers.has('x-test-auth')
            ? { id: 'synthetic-user', name: 'Seller', role: 'user' }
            : null,
        findMembership: async (id) =>
          id === own.workspaceId ? { memberId: own.memberId, role: WorkspaceRole.AGENT } : null,
        createProduct: async () => {
          throw new Error('reads never create products');
        },
        adjustStock: async () => {
          throw new Error('reads never adjust stock');
        },
        createEnabled: false,
        stockAdjustEnabled: false,
      })
    );
    const base = '/api/workspaces/' + own.workspaceId + '/products';
    const get = (path: string) => app.request(path, { headers: { 'x-test-auth': '1' } });
    expect((await app.request(base)).status).toBe(401);
    expect((await get('/api/workspaces/' + other.workspaceId + '/products')).status).toBe(404);
    expect((await get(base + '/variants?limit=101')).status).toBe(422);
    const first = await (await get(base + '?limit=1')).json();
    expect(first.items).toHaveLength(1);
    expect(first.cursor).toBe(first.items[0].id);
    const second = await (await get(base + '?limit=1&cursor=' + first.cursor)).json();
    expect(second.items).toHaveLength(1);
    expect(second.items[0].id).not.toBe(first.items[0].id);
    expect(second.cursor).toBeNull();
    expect((await (await get(base + '?q=' + encodeURIComponent('%'))).json()).items).toEqual([
      expect.objectContaining({ id: active!.id }),
    ]);
    expect((await (await get(base + '?q=NEW-SKU')).json()).items).toEqual([
      expect.objectContaining({ id: active!.id }),
    ]);
    const item = (await (await get(base + '/variants?productId=' + own.productId)).json()).items[0];
    expect(item).toMatchObject({
      id: own.variantId,
      onHand: 10,
      reserved: 3,
      available: 7,
      salePriceMinor: 10000,
      currency: 'INR',
    });
    expect(item).not.toHaveProperty('purchasePriceMinor');
    expect(item).not.toHaveProperty('workspaceId');
    expect(
      (await (await get(base + '/variants?productId=' + other.productId)).json()).items
    ).toEqual([]);
    const all = await (await get(base + '/variants')).json();
    expect(all.items).toHaveLength(2);
    expect((await (await get(base + '/variants?q=NEW-SKU')).json()).items).toHaveLength(1);
  });
});
