import { workspaceMembers } from '@repo/database';
import { eq } from 'drizzle-orm';

// Test-only reach into the client package's source (apps/api has no dependency on it): only the wrapper modules are
// imported, never the package index, which pulls in React.
import {
  listCatalogProducts,
  listCatalogVariants,
} from '../../../../packages/api-client/src/catalog';
import { createApiClient } from '../../../../packages/api-client/src/client';
import { ApiError } from '../../../../packages/api-client/src/errors';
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

const ORIGIN = 'http://catalog-read-actor.test';

// A typed client whose only transport is the real mounted routes: no socket, no mocked response.
function clientFor(tenant: Tenant, options: Parameters<typeof mountCatalog>[1]) {
  const { app } = mountCatalog(tenant, options);
  return createApiClient(ORIGIN, {
    fetch: async (input, init) => app.fetch(new Request(input, init)),
  });
}

describe('typed catalog client against the real read routes', () => {
  it('pages products and variants with strict contract parsing and never receives cost or workspace fields', async () => {
    const t = await inboxTenant(test.db);
    const seed = await seedCatalog(test.db, t.workspaceId, 'Own', 3);
    const client = clientFor(t, { db: test.db });

    const first = await listCatalogProducts(client, t.workspaceId, { limit: 2 });
    expect(first.items).toHaveLength(2);
    expect(first.cursor).toBe(first.items[1]!.id);
    const second = await listCatalogProducts(client, t.workspaceId, {
      limit: 2,
      cursor: first.cursor!,
    });
    expect([...first.items, ...second.items].map((item) => item.id).sort()).toEqual(
      [...seed.productIds].sort()
    );
    expect(second.cursor).toBeNull();

    const variants = await listCatalogVariants(client, t.workspaceId, {
      productId: seed.productIds[0],
    });
    expect(variants.items).toEqual([
      expect.objectContaining({
        id: seed.variantIds[0],
        available: 8,
        productId: seed.productIds[0],
      }),
    ]);
  });

  it('surfaces a mid-pagination removal as a 404 ApiError with no rows, and a rebind the same way', async () => {
    const t = await inboxTenant(test.db);
    await seedCatalog(test.db, t.workspaceId, 'Own', 3);
    const stranger = await addUser(test.db);
    let mode: 'ok' | 'removed' | 'rebound' = 'ok';
    const client = clientFor(t, {
      db: test.db,
      gap: async () => {
        if (mode === 'removed') {
          await test.db
            .update(workspaceMembers)
            .set({ removedAt: new Date() })
            .where(eq(workspaceMembers.id, t.memberId));
        }
        if (mode === 'rebound') {
          await test.db
            .update(workspaceMembers)
            .set({ removedAt: null, userId: stranger })
            .where(eq(workspaceMembers.id, t.memberId));
        }
      },
    });
    const first = await listCatalogProducts(client, t.workspaceId, { limit: 1 });
    expect(first.items).toHaveLength(1);

    for (const next of ['removed', 'rebound'] as const) {
      mode = next;
      const refused = await listCatalogProducts(client, t.workspaceId, {
        limit: 1,
        cursor: first.cursor!,
      }).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(ApiError);
      expect(refused).toMatchObject({ status: 404, code: 'workspace_not_found' });
      const variantRefusal = await listCatalogVariants(client, t.workspaceId, {}).catch(
        (error: unknown) => error
      );
      expect(variantRefusal).toMatchObject({ status: 404, code: 'workspace_not_found' });
    }
  });
});
