import { randomUUID } from 'node:crypto';
import { permissionsForRole, WorkspaceRole } from '@repo/contracts';
import {
  catalogOptionNames,
  catalogOptionValues,
  catalogVariantDetails,
  catalogVariantOptions,
  customers,
  orderItems,
  productVariants,
  workspaceMembers,
  type Database,
} from '@repo/database';
import { and, eq, isNull } from 'drizzle-orm';
import { Hono } from 'hono';

import { createManualOrder } from '../../src/modules/orders/createOrder';
import { adjustStock } from '../../src/modules/productManagement/adjustStock';
import { createProduct } from '../../src/modules/productManagement/createProduct';
import { catalogWritePolicy } from '../../src/modules/productManagement/policy';
import { createProductRoutes } from '../../src/modules/products/routes';
import { catalogTenant, addCatalogMember, type CatalogActor } from '../utils/productFixtures';
import { rejectedPgCode, PG_ERROR_CODES } from '../utils/pgError';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

const input = {
  name: 'Synthetic Tea',
  variants: [
    {
      regularPriceMinor: 79900,
      discount: { kind: 'percent', basisPoints: 1000 },
      options: [
        { name: 'Flavor', value: 'Mango' },
        { name: 'Pack size', value: '1 L' },
      ],
    },
    {
      regularPriceMinor: 79900,
      discount: { kind: 'flat', amountMinor: 10000 },
      options: [
        { name: ' flavor ', value: 'MANGO' },
        { name: 'PACK size', value: '2 L' },
      ],
    },
  ],
};

describe('catalog option and discount HTTP foundation (real Postgres)', () => {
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
    tenant = await catalogTenant(db);
    other = await catalogTenant(db, WorkspaceRole.OWNER);
  });

  /** Mounts the actual gated product route and its transaction over the disposable test database. */
  function app(createEnabled = true) {
    return new Hono().route(
      '/',
      createProductRoutes({
        db,
        getSessionUser: async (headers) => {
          const id = headers.get('x-test-user');
          return id ? { id, name: 'Synthetic Seller', role: 'user' } : null;
        },
        findMembership: async (workspaceId, userId) => {
          const [member] = await db
            .select({ memberId: workspaceMembers.id, role: workspaceMembers.role })
            .from(workspaceMembers)
            .where(
              and(
                eq(workspaceMembers.workspaceId, workspaceId),
                eq(workspaceMembers.userId, userId),
                isNull(workspaceMembers.removedAt)
              )
            );
          return member ? { memberId: member.memberId, role: member.role as WorkspaceRole } : null;
        },
        createEnabled,
        stockAdjustEnabled: createEnabled,
        createProduct: (request) => createProduct(db, request, catalogWritePolicy),
        adjustStock: (request) => adjustStock(db, request, catalogWritePolicy),
      })
    );
  }

  /** Creates a scoped product request using only synthetic fixture identity. */
  function post(actor = tenant, body: unknown = input, key = randomUUID(), enabled = true) {
    return app(enabled).request('/api/workspaces/' + actor.workspaceId + '/products', {
      method: 'POST',
      headers: {
        'x-test-user': actor.userId,
        'content-type': 'application/json',
        'Idempotency-Key': key,
      },
      body: JSON.stringify(body),
    });
  }

  /** Reads an option/variant page through its actual permission and workspace middleware. */
  function get(actor: CatalogActor, path: string) {
    return app().request('/api/workspaces/' + actor.workspaceId + '/products' + path, {
      headers: { 'x-test-user': actor.userId },
    });
  }

  it('creates reusable normalized option names and values, returns effective prices, and replays exactly once', async () => {
    const key = randomUUID();
    const response = await post(tenant, input, key);
    expect(response.status).toBe(201);
    const created = (await response.json()).product;
    expect(
      created.variants.map((variant: { salePriceMinor: number }) => variant.salePriceMinor)
    ).toEqual([71910, 69900]);
    expect(created.variants[0].details).toMatchObject({
      regularPriceMinor: 79900,
      discount: { kind: 'percent', basisPoints: 1000 },
      options: expect.arrayContaining([
        expect.objectContaining({ name: 'Flavor', value: 'Mango' }),
      ]),
    });
    expect(await db.select().from(catalogOptionNames)).toHaveLength(2);
    expect(await db.select().from(catalogOptionValues)).toHaveLength(3);
    expect(await db.select().from(catalogVariantDetails)).toHaveLength(2);
    expect(await db.select().from(catalogVariantOptions)).toHaveLength(4);
    const replay = await post(tenant, input, key);
    expect(replay.status).toBe(200);
    expect((await replay.json()).product).toEqual(created);
    const changed = await post(
      tenant,
      {
        ...input,
        variants: [{ ...input.variants[0], regularPriceMinor: 80000 }, input.variants[1]],
      },
      key
    );
    expect(changed.status).toBe(409);
    expect(await db.select().from(catalogVariantDetails)).toHaveLength(2);
    const rows = await (await get(tenant, '/variants?productId=' + created.id)).json();
    expect(rows.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: created.variants[0].id,
          salePriceMinor: 71910,
          details: created.variants[0].details,
        }),
      ])
    );
    expect(JSON.stringify(rows)).not.toContain('purchasePrice');
    expect(JSON.stringify(rows)).not.toContain('workspaceId');
    const names = await (await get(tenant, '/options?q=ＦＬＡＶ')).json();
    expect(names.items).toHaveLength(1);
    expect(names.items[0].name).toBe('Flavor');
    const values = await (
      await get(tenant, '/options/' + names.items[0].id + '/values?q=MANGO')
    ).json();
    expect(values.items).toEqual([expect.objectContaining({ value: 'Mango' })]);
    expect((await (await get(other, '/options')).json()).items).toEqual([]);
    expect(
      (await (await get(other, '/options/' + names.items[0].id + '/values')).json()).items
    ).toEqual([]);
    expect((await get(tenant, '/options/invalid/values')).status).toBe(422);
  });

  it('serializes concurrent dictionary creation and keeps permission and write gates unchanged', async () => {
    const agent = await addCatalogMember(db, tenant.workspaceId, WorkspaceRole.AGENT);
    expect((await post(agent)).status).toBe(403);
    expect((await post(tenant, input, randomUUID(), false)).status).toBe(503);
    expect(await db.select().from(catalogOptionNames)).toHaveLength(0);
    const responses = await Promise.all([
      post(tenant, input),
      post(tenant, { ...input, name: 'Another synthetic product' }),
    ]);
    expect(responses.map((response) => response.status)).toEqual([201, 201]);
    expect(await db.select().from(catalogOptionNames)).toHaveLength(2);
    expect(await db.select().from(catalogOptionValues)).toHaveLength(3);
    expect(await db.select().from(catalogVariantDetails)).toHaveLength(4);
    expect(await db.select().from(catalogVariantOptions)).toHaveLength(8);
    expect((await post(other)).status).toBe(201);
    expect(await db.select().from(catalogOptionNames)).toHaveLength(4);
  });

  it('creates the maximum bounded variant and option batch, then returns a complete paginated projection', async () => {
    const body = {
      name: 'Synthetic configured product',
      variants: Array.from({ length: 100 }, (_, index) => ({
        label: 'Variant ' + index,
        regularPriceMinor: 1000,
        options: Array.from({ length: 8 }, (_, dimension) => ({
          name: 'Dimension ' + dimension,
          value: 'Choice ' + index,
        })),
      })),
    };
    const response = await post(tenant, body);
    expect(response.status).toBe(201);
    const created = (await response.json()).product;
    expect(created.variants).toHaveLength(100);
    expect(await db.select().from(catalogOptionNames)).toHaveLength(8);
    expect(await db.select().from(catalogOptionValues)).toHaveLength(800);
    expect(await db.select().from(catalogVariantDetails)).toHaveLength(100);
    expect(await db.select().from(catalogVariantOptions)).toHaveLength(800);
    const listed = await (
      await get(tenant, '/variants?productId=' + created.id + '&limit=100')
    ).json();
    expect(listed.items).toHaveLength(100);
    expect(listed.cursor).toBeNull();
    expect(
      listed.items.every(
        (variant: { details: { options: unknown[] } }) => variant.details.options.length === 8
      )
    ).toBe(true);
  });

  it('enforces combination consistency, same-tenant option mapping and matching effective price in the database', async () => {
    expect((await post()).status).toBe(201);
    expect((await post(other)).status).toBe(201);
    const own = (
      await db
        .select()
        .from(catalogVariantDetails)
        .where(eq(catalogVariantDetails.workspaceId, tenant.workspaceId))
    )[0]!;
    const foreignOption = (
      await db
        .select()
        .from(catalogOptionValues)
        .where(eq(catalogOptionValues.workspaceId, other.workspaceId))
    )[0]!;
    const ownOption = (
      await db
        .select()
        .from(catalogVariantOptions)
        .where(
          and(
            eq(catalogVariantOptions.workspaceId, tenant.workspaceId),
            eq(catalogVariantOptions.variantId, own.variantId)
          )
        )
    )[0]!;
    expect(
      await rejectedPgCode(
        db
          .update(catalogVariantOptions)
          .set({ optionValueId: foreignOption.id })
          .where(
            and(
              eq(catalogVariantOptions.workspaceId, tenant.workspaceId),
              eq(catalogVariantOptions.variantId, own.variantId),
              eq(catalogVariantOptions.optionNameId, ownOption.optionNameId)
            )
          )
      )
    ).toBe(PG_ERROR_CODES.FOREIGN_KEY_VIOLATION);
    expect(
      await rejectedPgCode(
        db
          .delete(catalogVariantOptions)
          .where(
            and(
              eq(catalogVariantOptions.workspaceId, tenant.workspaceId),
              eq(catalogVariantOptions.variantId, own.variantId),
              eq(catalogVariantOptions.optionNameId, ownOption.optionNameId)
            )
          )
      )
    ).toBe(PG_ERROR_CODES.CHECK_VIOLATION);
    expect(
      await rejectedPgCode(
        db
          .update(productVariants)
          .set({ salePriceMinor: 1 })
          .where(eq(productVariants.id, own.variantId))
      )
    ).toBe(PG_ERROR_CODES.FOREIGN_KEY_VIOLATION);
    expect(
      await rejectedPgCode(
        db.transaction(async (tx) => {
          const [second] = await tx
            .insert(productVariants)
            .values({
              workspaceId: own.workspaceId,
              productId: own.productId,
              salePriceMinor: own.salePriceMinor,
            })
            .returning();
          await tx.insert(catalogVariantDetails).values({ ...own, variantId: second!.id });
        })
      )
    ).toBe(PG_ERROR_CODES.UNIQUE_VIOLATION);
  });

  it('uses the effective unit price once in actual order creation and preserves the order snapshot', async () => {
    const created = (await (await post()).json()).product;
    const selectedVariant = created.variants[0];
    const [customer] = await db
      .insert(customers)
      .values({
        workspaceId: tenant.workspaceId,
        displayName: 'Synthetic Customer',
      })
      .returning();
    const { order } = await createManualOrder(db, {
      userId: tenant.userId,
      workspaceId: tenant.workspaceId,
      memberId: tenant.memberId,
      permissions: permissionsForRole(WorkspaceRole.ADMIN),
      idempotencyKey: randomUUID(),
      input: {
        customerId: customer!.id,
        lines: [{ variantId: selectedVariant.id, quantity: 2, discountMinor: 0 }],
        shippingMinor: 0,
        shippingAddress: {
          recipientName: 'TEST-ONLY Recipient',
          phone: '+12025550100',
          line1: 'TEST-ONLY Address',
          city: 'TEST-ONLY City',
          state: 'TEST-ONLY State',
          postalCode: '999999',
          country: 'IN',
        },
      },
    });
    expect(order.items[0]).toMatchObject({
      unitPriceMinor: 71910,
      quantity: 2,
      discountMinor: 0,
      totalMinor: 143820,
    });
    // Future authorized edit may update both catalog prices atomically; existing immutable order rows stay unchanged.
    await db.transaction(async (tx) => {
      await tx
        .update(productVariants)
        .set({ salePriceMinor: 100 })
        .where(eq(productVariants.id, selectedVariant.id));
      await tx
        .update(catalogVariantDetails)
        .set({
          salePriceMinor: 100,
          regularPriceMinor: 100,
          discountKind: null,
          discountValue: null,
        })
        .where(eq(catalogVariantDetails.variantId, selectedVariant.id));
    });
    // The immutable snapshot is the stored row, not a newly calculated catalog projection.
    const [stored] = await db.select().from(orderItems).where(eq(orderItems.orderId, order.id));
    expect(stored).toMatchObject({
      unitPriceMinor: 71910,
      quantity: 2,
      discountMinor: 0,
      totalMinor: 143820,
    });
  });
});
