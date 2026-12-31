import { WorkspaceRole } from '@repo/contracts';
import { stockMovements, workspaceMembers, type Database } from '@repo/database';
import { eq } from 'drizzle-orm';

import {
  listCatalogProducts,
  listCatalogVariants,
} from '../../../../packages/api-client/src/catalog';
import { createApiClient } from '../../../../packages/api-client/src/client';
import { ApiError } from '../../../../packages/api-client/src/errors';
import { getStockHistory } from '../../../../packages/api-client/src/stockHistory';
import { readStockHistory } from '../../src/modules/inventory/readStockHistory';
import { createInventoryRoutes } from '../../src/modules/inventory/routes';
import { addUser, mountCatalog, seedCatalog, type Tenant } from '../utils/catalogReadHarness';
import { inboxTenant } from '../utils/inboxFixtures';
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

/** Mounts the actual catalog and inventory readers behind the same synthetic session/claim. No socket or write router is used. */
function clientFor(db: Database, caller: Tenant) {
  const { app } = mountCatalog(caller, { db });
  app.route(
    '/',
    createInventoryRoutes({
      getSessionUser: async () => ({ id: caller.userId, name: 'Synthetic', role: 'user' }),
      findMembership: async (workspaceId) =>
        workspaceId === caller.workspaceId
          ? { memberId: caller.memberId, role: WorkspaceRole.AGENT }
          : null,
      readStockHistory: (request) => readStockHistory(db, request),
    })
  );
  const responses: string[] = [];
  const client = createApiClient('http://variant-ledger.test', {
    fetch: async (input, init) => {
      const response = await app.fetch(new Request(input, init));
      responses.push(response.headers.get('cache-control') ?? '');
      return response;
    },
  });
  return { client, responses };
}

/** Seeds a synthetic ledger movement; the read tests never invoke the stock adjustment endpoint. */
async function seedMovement(db: Database, tenant: Tenant, variantId: string, index: number) {
  const [row] = await db
    .insert(stockMovements)
    .values({
      workspaceId: tenant.workspaceId,
      variantId,
      kind: 'adjustment',
      quantity: index + 1,
      reason: 'SYNTHETIC-PRIVATE-NOTE',
      createdByMemberId: tenant.memberId,
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, index)),
    })
    .returning();
  return row!;
}

describe('typed catalog product → variant → ledger journey (disposable Postgres)', () => {
  it('uses the loaded variant ID and opaque cursor, never leaks another variant, tenant, or unauthorized note', async () => {
    const { db } = test;
    const tenant = await inboxTenant(db);
    const other = await inboxTenant(db);
    const own = await seedCatalog(db, tenant.workspaceId, 'Own', 2);
    const foreign = await seedCatalog(db, other.workspaceId, 'Foreign', 1);
    const first = await seedMovement(db, tenant, own.variantIds[0]!, 0);
    const second = await seedMovement(db, tenant, own.variantIds[0]!, 1);
    await seedMovement(db, tenant, own.variantIds[1]!, 2);
    await seedMovement(db, other, foreign.variantIds[0]!, 3);
    const before = await db.select().from(stockMovements).orderBy(stockMovements.id);
    const { client, responses } = clientFor(db, tenant);

    const page = await listCatalogProducts(client, tenant.workspaceId, {});
    const product = page.items.find((row) => row.id === own.productIds[0])!;
    const variants = await listCatalogVariants(client, tenant.workspaceId, {
      productId: product.id,
    });
    expect(variants.items).toHaveLength(1);
    const variantId = variants.items[0]!.id;
    expect(variantId).toBe(own.variantIds[0]);

    const history = await getStockHistory(client, tenant.workspaceId, { variantId, limit: 1 });
    expect(history.items).toMatchObject([
      { id: second.id, variant: { id: variantId }, onHandDelta: 2 },
    ]);
    expect(history.nextCursor).not.toBeNull();
    expect(history.access.note).toBe(false);
    expect(JSON.stringify(history)).not.toContain('SYNTHETIC-PRIVATE-NOTE');
    const next = await getStockHistory(client, tenant.workspaceId, {
      variantId,
      limit: 1,
      cursor: history.nextCursor!,
    });
    expect(next.items).toMatchObject([{ id: first.id, variant: { id: variantId } }]);
    expect(next.nextCursor).toBeNull();
    await expect(
      getStockHistory(client, tenant.workspaceId, {
        variantId: own.variantIds[1],
        cursor: history.nextCursor!,
      })
    ).rejects.toMatchObject({ status: 422 });
    const foreignFilter = await getStockHistory(client, tenant.workspaceId, {
      variantId: foreign.variantIds[0],
    });
    expect(foreignFilter.items).toEqual([]);
    await expect(getStockHistory(client, other.workspaceId, { variantId })).rejects.toMatchObject({
      status: 404,
    });
    expect(responses.every((value) => value.includes('no-store'))).toBe(true);
    expect(await db.select().from(stockMovements).orderBy(stockMovements.id)).toEqual(before);
  });

  it('rejects a prior loaded variant after the actual member is rebound, even if middleware retains its old claim', async () => {
    const { db } = test;
    const tenant = await inboxTenant(db);
    const own = await seedCatalog(db, tenant.workspaceId, 'Own', 1);
    await seedMovement(db, tenant, own.variantIds[0]!, 0);
    const { client } = clientFor(db, tenant);
    const variants = await listCatalogVariants(client, tenant.workspaceId, {
      productId: own.productIds[0],
    });
    const variantId = variants.items[0]!.id;
    expect((await getStockHistory(client, tenant.workspaceId, { variantId })).items).toHaveLength(
      1
    );
    const replacement = await addUser(db);
    await db
      .update(workspaceMembers)
      .set({ userId: replacement })
      .where(eq(workspaceMembers.id, tenant.memberId));
    const failure = await getStockHistory(client, tenant.workspaceId, { variantId }).catch(
      (error: unknown) => error
    );
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure).toMatchObject({ status: 403 });
    await expect(
      listCatalogVariants(client, tenant.workspaceId, { productId: own.productIds[0] })
    ).rejects.toMatchObject({ status: 404 });
  });
});
