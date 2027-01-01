import { randomUUID } from 'node:crypto';

import { WorkspaceRole, WorkspaceStatus } from '@repo/contracts';
import { productVariants, workspaceMembers, workspaces, type Database } from '@repo/database';
import { eq, sql } from 'drizzle-orm';

import {
  listOptionNames,
  listOptionValues,
  listProducts,
  listVariants,
} from '../../src/modules/products/queries';
import {
  COST_MINOR,
  FOREIGN_MARKER,
  addUser as addUserTo,
  mountCatalog,
  seedCatalog,
  type MountOptions,
  type Tenant,
} from '../utils/catalogReadHarness';
import { inboxTenant } from '../utils/inboxFixtures';
import { overrideTransaction } from '../utils/overrideTransaction';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

let test: TestDatabase;
beforeAll(async () => {
  test = await createTestDatabase();
});
afterAll(async () => {
  await test?.dispose();
});
beforeEach(async () => {
  await test.truncateAll();
});

const mount = (tenant: Tenant, options: Omit<MountOptions, 'db'> & { db?: Database } = {}) =>
  mountCatalog(tenant, { db: test.db, ...options });
const seedTenant = (workspaceId: string, label: string, count?: number) =>
  seedCatalog(test.db, workspaceId, label, count);
const addUser = () => addUserTo(test.db);

// Every catalog read route, relative to the products base; the option-values path needs the option name id.
function readPaths(optionNameId: string) {
  return ['', '/variants', '/options', `/options/${optionNameId}/values`];
}

describe('catalog reads re-check the exact session actor over real Postgres', () => {
  it('returns only the allowlisted fields to the bound actor and marks every answer private', async () => {
    const t = await inboxTenant(test.db);
    const seed = await seedTenant(t.workspaceId, 'Own');
    const { get } = mount(t);

    const productPage = await get('');
    expect(productPage.status).toBe(200);
    expect(productPage.headers.get('cache-control')).toBe('private, no-store');
    const productBody = await productPage.json();
    expect(productBody.items).toHaveLength(3);
    for (const item of productBody.items) {
      expect(Object.keys(item).sort()).toEqual([
        'category',
        'description',
        'id',
        'name',
        'version',
      ]);
    }

    const variantBody = await (await get('/variants')).json();
    expect(variantBody.items.map((item: { id: string }) => item.id).sort()).toEqual(
      [...seed.variantIds].sort()
    );
    for (const item of variantBody.items) {
      expect(Object.keys(item).sort()).toEqual(
        [
          'available',
          'currency',
          'id',
          'label',
          'onHand',
          'productId',
          'productName',
          'reserved',
          'salePriceMinor',
          'sku',
          'taxBasisPoints',
          'version',
        ].sort()
      );
      // Compare every allowed value to the seeded public projection. Random UUIDs may contain
      // the digits of COST_MINOR, so searching the serialized JSON for a substring is invalid.
      const index = seed.variantIds.indexOf(item.id);
      expect(index).toBeGreaterThanOrEqual(0);
      expect(item).toEqual({
        id: seed.variantIds[index],
        productId: seed.productIds[index],
        productName: `Own product ${index}`,
        sku: `Own-SKU-${index}`,
        label: null,
        currency: 'INR',
        salePriceMinor: 1000 + index,
        taxBasisPoints: 0,
        onHand: 10,
        reserved: 2,
        available: 8,
        version: 1,
      });
      expect(Object.values(item)).not.toContain(COST_MINOR);
      expect(Object.values(item)).not.toContain(String(COST_MINOR));
    }
    expect(Object.keys(variantBody).sort()).toEqual(['cursor', 'items']);
    expect(variantBody.cursor).toBeNull();
    expect(JSON.stringify(variantBody)).not.toContain(t.workspaceId);

    const names = await (await get('/options')).json();
    expect(names.items).toEqual([{ id: seed.optionNameId, name: 'Own Flavor' }]);
    const values = await (await get(`/options/${seed.optionNameId}/values`)).json();
    expect(values.items).toEqual([expect.objectContaining({ value: 'Own Mango' })]);
  });

  it('refuses every read with a 404 and no rows when the member is rebound to another user mid-request', async () => {
    const t = await inboxTenant(test.db);
    const seed = await seedTenant(t.workspaceId, 'Own');
    const stranger = await addUser();
    const { get } = mount(t, {
      gap: async () => {
        await test.db
          .update(workspaceMembers)
          .set({ userId: stranger })
          .where(eq(workspaceMembers.id, t.memberId));
      },
    });
    for (const path of readPaths(seed.optionNameId)) {
      const response = await get(path);
      expect(response.status).toBe(404);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      const body = await response.json();
      expect(body).toEqual({
        error: expect.objectContaining({ code: 'workspace_not_found' }),
      });
      expect(JSON.stringify(body)).not.toContain('Own');
    }
  });

  it('refuses every read with a 404 when the member is removed mid-request', async () => {
    const t = await inboxTenant(test.db);
    const seed = await seedTenant(t.workspaceId, 'Own');
    const { get } = mount(t, {
      gap: async () => {
        await test.db
          .update(workspaceMembers)
          .set({ removedAt: new Date() })
          .where(eq(workspaceMembers.id, t.memberId));
      },
    });
    for (const path of readPaths(seed.optionNameId)) {
      const response = await get(path);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({
        error: expect.objectContaining({ code: 'workspace_not_found' }),
      });
    }
  });

  it('refuses every read with a 404 when the workspace stops being active mid-request', async () => {
    const t = await inboxTenant(test.db);
    const seed = await seedTenant(t.workspaceId, 'Own');
    const { get } = mount(t, {
      gap: async () => {
        await test.db
          .update(workspaces)
          .set({ status: WorkspaceStatus.DELETING })
          .where(eq(workspaces.id, t.workspaceId));
      },
    });
    for (const path of readPaths(seed.optionNameId)) {
      const response = await get(path);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({
        error: expect.objectContaining({ code: 'workspace_not_found' }),
      });
    }
  });

  it('keeps reads available after a demotion, since every role holds products.read', async () => {
    const t = await inboxTenant(test.db);
    await seedTenant(t.workspaceId, 'Own');
    await test.db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.ADMIN })
      .where(eq(workspaceMembers.id, t.memberId));
    // Demoted between the middleware's check and the read: reading is a capability every role keeps, so it still succeeds
    // with the same projection. (No supported role lacks products.read, so a demotion cannot revoke a catalog read.)
    const { get } = mount(t, {
      claimedRole: WorkspaceRole.ADMIN,
      gap: async () => {
        await test.db
          .update(workspaceMembers)
          .set({ role: WorkspaceRole.AGENT })
          .where(eq(workspaceMembers.id, t.memberId));
      },
    });
    const response = await get('');
    expect(response.status).toBe(200);
    expect((await response.json()).items).toHaveLength(3);
  });

  it('intersects the claimed permissions with the stored role: a claim without products.read is forbidden', async () => {
    const t = await inboxTenant(test.db);
    await seedTenant(t.workspaceId, 'Own');
    const actor = {
      workspaceId: t.workspaceId,
      memberId: t.memberId,
      actorUserId: t.userId,
    };
    // The stored role grants it but the request claimed nothing: neither side can widen the other.
    for (const read of [
      () => listProducts(test.db, { ...actor, permissions: [] }, {}),
      () => listVariants(test.db, { ...actor, permissions: ['inbox.read'] }, {}),
      () => listOptionNames(test.db, { ...actor, permissions: [] }, {}),
      () => listOptionValues(test.db, { ...actor, permissions: [] }, randomUUID(), {}),
    ]) {
      await expect(read()).rejects.toMatchObject({ kind: 'forbidden' });
    }
    await expect(
      listProducts(test.db, { ...actor, permissions: ['products.read'] }, {})
    ).resolves.toMatchObject({ items: expect.any(Array) });
    // A non-UUID identifier is refused as a missing member before any query.
    await expect(
      listProducts(
        test.db,
        { ...actor, actorUserId: 'synthetic-user', permissions: ['products.read'] },
        {}
      )
    ).rejects.toMatchObject({ kind: 'workspace_not_found' });
  });

  it('refuses the next page with no rows when the actor is removed between pages, and serves it again once restored', async () => {
    const t = await inboxTenant(test.db);
    await seedTenant(t.workspaceId, 'Own', 3);
    let removed = false;
    const { get } = mount(t, {
      gap: async () => {
        if (!removed) return;
        await test.db
          .update(workspaceMembers)
          .set({ removedAt: new Date() })
          .where(eq(workspaceMembers.id, t.memberId));
      },
    });
    const first = await (await get('?limit=2')).json();
    expect(first.items).toHaveLength(2);
    expect(first.cursor).toBe(first.items[1].id);

    removed = true;
    const refused = await get(`?limit=2&cursor=${first.cursor}`);
    expect(refused.status).toBe(404);
    expect(await refused.json()).not.toHaveProperty('items');

    removed = false;
    await test.db
      .update(workspaceMembers)
      .set({ removedAt: null })
      .where(eq(workspaceMembers.id, t.memberId));
    const second = await (await get(`?limit=2&cursor=${first.cursor}`)).json();
    expect(second.items).toHaveLength(1);
    expect(second.cursor).toBeNull();
  });

  it('never projects another tenant through a foreign cursor, product filter, option name or member id', async () => {
    const own = await inboxTenant(test.db);
    const foreign = await inboxTenant(test.db);
    const ownSeed = await seedTenant(own.workspaceId, 'Own');
    const foreignSeed = await seedTenant(foreign.workspaceId, FOREIGN_MARKER);
    const { get } = mount(own);

    // A foreign row id is only a boundary value: the page still holds this workspace's rows alone.
    const afterForeignCursor = await (await get(`?cursor=${foreignSeed.productIds[0]}`)).json();
    for (const item of afterForeignCursor.items) {
      expect(ownSeed.productIds).toContain(item.id);
    }
    const variantsOfForeign = await (
      await get(`/variants?productId=${foreignSeed.productIds[0]}`)
    ).json();
    expect(variantsOfForeign).toEqual({ items: [], cursor: null });
    const valuesOfForeign = await (await get(`/options/${foreignSeed.optionNameId}/values`)).json();
    expect(valuesOfForeign).toEqual({ items: [], cursor: null });
    for (const path of ['', '/variants', '/options', `/options/${ownSeed.optionNameId}/values`]) {
      expect(JSON.stringify(await (await get(path)).json())).not.toContain(FOREIGN_MARKER);
    }
    // A foreign search term finds nothing of this tenant's and nothing of the other's.
    expect(await (await get(`?q=${FOREIGN_MARKER}`)).json()).toEqual({ items: [], cursor: null });

    // The membership claim for a member of another workspace is refused inside the snapshot.
    const borrowed = mount(own, { memberId: foreign.memberId });
    for (const path of readPaths(ownSeed.optionNameId)) {
      expect((await borrowed.get(path)).status).toBe(404);
    }
    // A signed-in user of another workspace is not a member here.
    const outsider = mount(own, { sessionUserId: foreign.userId });
    expect((await outsider.get('')).status).toBe(404);
    // A workspace path the finder does not know is the same not-found.
    const missing = await mount(own).app.request(`/api/workspaces/${foreign.workspaceId}/products`);
    expect(missing.status).toBe(404);
  });

  it('reads the actor check and the page in one read-only repeatable-read snapshot', async () => {
    const t = await inboxTenant(test.db);
    const seed = await seedTenant(t.workspaceId, 'Own');
    const observed: string[] = [];
    // Records the isolation PostgreSQL really applied, then commits an increment to one variant's stock from another connection
    // after the snapshot began.
    const spied = overrideTransaction(test.db, (run, config) =>
      test.db.transaction(async (tx) => {
        const rows = await tx.execute<{ isolation: string; read_only: string }>(
          sql`select current_setting('transaction_isolation') as isolation, current_setting('transaction_read_only') as read_only`
        );
        const [row] = rows;
        observed.push(`${row!.isolation}/${row!.read_only}`);
        await test.db
          .update(productVariants)
          .set({ onHand: sql`${productVariants.onHand} + 1` })
          .where(eq(productVariants.id, seed.variantIds[0]!));
        return run(tx);
      }, config)
    );
    const { get } = mount(t, { db: spied });

    const bodies: Record<string, { items: { id: string; onHand?: number }[] }> = {};
    for (const path of readPaths(seed.optionNameId)) {
      const response = await get(path);
      expect(response.status).toBe(200);
      bodies[path] = await response.json();
    }
    expect(observed).toEqual(Array(4).fill('repeatable read/on'));
    // Each request's own +1 committed after its snapshot began: the products request ran first (10 -> 11), so the variants
    // answer shows 11, not the 12 the table holds once its own increment commits; four increments leave 14 stored.
    const [stored] = await test.db
      .select({ onHand: productVariants.onHand })
      .from(productVariants)
      .where(eq(productVariants.id, seed.variantIds[0]!));
    expect(stored!.onHand).toBe(14);
    const firstVariant = bodies['/variants']!.items.find((item) => item.id === seed.variantIds[0]);
    expect(firstVariant!.onHand).toBe(11);
  });
});
