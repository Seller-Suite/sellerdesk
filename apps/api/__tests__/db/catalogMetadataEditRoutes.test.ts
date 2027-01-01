import { WorkspaceRole } from '@repo/contracts';
import { orderItems, productVariants, products, workspaceMembers } from '@repo/database';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';

import { createProductRoutes } from '../../src/modules/products/routes';
import { createOrder, orderTenant, type OrderTenant } from '../utils/orderFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

describe('catalog metadata edit through the actual products route', () => {
  let test: TestDatabase;
  beforeAll(async () => {
    test = await createTestDatabase();
  });
  afterAll(async () => {
    await test?.dispose();
  });

  const body = {
    expectedVersion: 1,
    name: ' New name ',
    description: 'A new description',
    category: null,
  };

  function createTestApp(tenant: OrderTenant, enabled = true, userId = tenant.userId) {
    return new Hono().route(
      '/',
      createProductRoutes({
        db: test.db,
        getSessionUser: async (headers) =>
          headers.has('x-test-auth') ? { id: userId, name: 'Seller', role: 'user' } : null,
        // Deliberately claim owner even if stored actor was removed or demoted.
        findMembership: async (id) =>
          id === tenant.workspaceId
            ? { memberId: tenant.memberId, role: WorkspaceRole.OWNER }
            : null,
        createProduct: async () => {
          throw new Error('not a create');
        },
        adjustStock: async () => {
          throw new Error('not a stock adjustment');
        },
        createEnabled: enabled,
        metadataEditEnabled: enabled,
        stockAdjustEnabled: false,
      })
    );
  }

  function send(
    app: ReturnType<typeof createTestApp>,
    tenant: OrderTenant,
    productId = tenant.productId,
    input: unknown = body
  ) {
    return app.request(`/api/workspaces/${tenant.workspaceId}/products/${productId}/metadata`, {
      method: 'PATCH',
      headers: { 'x-test-auth': '1', 'content-type': 'application/json' },
      body: JSON.stringify({
        expectedMemberId: tenant.memberId,
        expectedUserId: tenant.userId,
        ...(input as object),
      }),
    });
  }

  it('updates only active product metadata and revision; parallel writer/replay loses and history is unchanged', async () => {
    const { db } = test;
    const tenant = await orderTenant(db);
    await db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.ADMIN })
      .where(eq(workspaceMembers.id, tenant.memberId));
    await createOrder(db, tenant);
    const originalVariant = await db
      .select()
      .from(productVariants)
      .where(eq(productVariants.id, tenant.variantId));
    const originalLines = await db
      .select()
      .from(orderItems)
      .where(eq(orderItems.workspaceId, tenant.workspaceId));
    const app = createTestApp(tenant);
    const [first, second] = await Promise.all([send(app, tenant), send(app, tenant)]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    const result = first.status === 200 ? first : second;
    expect(result.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await result.json()).toEqual({
      actor: { workspaceId: tenant.workspaceId, memberId: tenant.memberId, userId: tenant.userId },
      product: {
        id: tenant.productId,
        name: 'New name',
        description: 'A new description',
        category: null,
        version: 2,
      },
    });
    expect((await send(app, tenant)).status).toBe(409);
    const recovery = await app.request(
      `/api/workspaces/${tenant.workspaceId}/products/${tenant.productId}/metadata`,
      { headers: { 'x-test-auth': '1' } }
    );
    expect(recovery.status).toBe(200);
    expect(recovery.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await recovery.json()).toEqual({
      actor: { workspaceId: tenant.workspaceId, memberId: tenant.memberId, userId: tenant.userId },
      product: {
        id: tenant.productId,
        name: 'New name',
        description: 'A new description',
        category: null,
        version: 2,
      },
    });
    expect(
      await db.select().from(productVariants).where(eq(productVariants.id, tenant.variantId))
    ).toEqual(originalVariant);
    expect(
      await db.select().from(orderItems).where(eq(orderItems.workspaceId, tenant.workspaceId))
    ).toEqual(originalLines);
  });

  it('refuses disabled writes, spoofed user, stale membership, cross-tenant and archived products', async () => {
    const { db } = test;
    const tenant = await orderTenant(db);
    await db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.ADMIN })
      .where(eq(workspaceMembers.id, tenant.memberId));
    const other = await orderTenant(db);
    expect((await send(createTestApp(tenant, false), tenant)).status).toBe(503);
    expect((await send(createTestApp(tenant, true, other.userId), tenant)).status).toBe(403);
    expect(
      (
        await send(createTestApp(tenant), tenant, tenant.productId, {
          ...body,
          expectedMemberId: other.memberId,
        })
      ).status
    ).toBe(403);
    expect((await send(createTestApp(tenant), tenant, other.productId)).status).toBe(404);
    expect(
      (await send(createTestApp(tenant), tenant, tenant.productId, { ...body, variants: [] }))
        .status
    ).toBe(422);
    await db.update(products).set({ status: 'archived' }).where(eq(products.id, tenant.productId));
    expect((await send(createTestApp(tenant), tenant)).status).toBe(404);
    await db.update(products).set({ status: 'active' }).where(eq(products.id, tenant.productId));
    await db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.AGENT })
      .where(eq(workspaceMembers.id, tenant.memberId));
    expect((await send(createTestApp(tenant), tenant)).status).toBe(403);
    await db
      .update(workspaceMembers)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMembers.id, tenant.memberId));
    expect((await send(createTestApp(tenant), tenant)).status).toBe(403);
    const [product] = await db.select().from(products).where(eq(products.id, tenant.productId));
    expect(product).toMatchObject({ name: 'Cotton kurta', version: 1 });
  });
});
