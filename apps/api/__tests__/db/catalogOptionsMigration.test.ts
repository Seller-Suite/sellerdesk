import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { WorkspaceRole } from '@repo/contracts';
import {
  catalogVariantDetails,
  productCreateRequests,
  productVariants,
  orderItems,
} from '@repo/database';
import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';

import { createProduct } from '../../src/modules/productManagement/createProduct';
import { catalogWritePolicy } from '../../src/modules/productManagement/policy';
import {
  createOrderBeforeFulfilmentMethod,
  readOrdersWithoutFulfilmentMethod,
} from '../utils/legacyOrders';
import { orderTenant } from '../utils/orderFixtures';
import { addCatalogMember, catalogTenant } from '../utils/productFixtures';
import {
  createTestDatabase,
  FULL_MIGRATIONS_FOLDER,
  type TestDatabase,
} from '../utils/testDatabase';

/** Keep only the existing migration entries; the real existing rows are written before applying catalog enrichment. */
function copyBeforeCatalog() {
  const target = mkdtempSync(path.join(tmpdir(), 'sd-catalog-migrations-'));
  cpSync(FULL_MIGRATIONS_FOLDER, target, { recursive: true });
  const journalPath = path.join(target, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
    entries: { tag: string; idx: number }[];
  };
  journal.entries = journal.entries.filter((entry) => entry.idx <= 18);
  expect(journal.entries.at(-1)?.tag).toBe('0018_stock_adjustment_requests');
  writeFileSync(journalPath, JSON.stringify(journal, null, 2));
  return target;
}

describe('catalog enrichment upgrade preserves legacy variants, orders and durable request hashes', () => {
  let previousFolder: string;
  let test: TestDatabase;
  beforeAll(async () => {
    previousFolder = copyBeforeCatalog();
    test = await createTestDatabase(previousFolder);
  });
  afterAll(async () => {
    await test?.dispose();
    if (previousFolder) rmSync(previousFolder, { recursive: true, force: true });
  });

  it('migrates existing data without rewriting prices or order snapshots, and still replays the legacy key', async () => {
    const db = test.db;
    const tenant = await orderTenant(db);
    await createOrderBeforeFulfilmentMethod(db, tenant);
    const actor = await addCatalogMember(db, tenant.workspaceId, WorkspaceRole.ADMIN);
    const request = {
      actor,
      idempotencyKey: 'legacy-upgrade-key',
      input: { name: 'Legacy product', variants: [{ salePriceMinor: 79900 }] },
    };
    const legacy = await createProduct(db, request, catalogWritePolicy);
    const beforeVariants = await db.select().from(productVariants).orderBy(productVariants.id);
    const beforeOrders = await readOrdersWithoutFulfilmentMethod(db);
    const beforeLines = await db.select().from(orderItems).orderBy(orderItems.id);
    const beforeKeys = await db
      .select()
      .from(productCreateRequests)
      .orderBy(productCreateRequests.productId);
    await migrate(db, { migrationsFolder: FULL_MIGRATIONS_FOLDER });
    const journal = JSON.parse(
      readFileSync(path.join(FULL_MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8')
    ) as {
      entries: { tag: string; idx: number }[];
    };
    expect(journal.entries.find((entry) => entry.idx === 19)?.tag).toBe('0019_order_search_trgm');
    expect(journal.entries.find((entry) => entry.idx === 20)?.tag).toBe(
      '0020_catalog_options_discounts'
    );
    const [applied] = await db.execute<{ count: number }>(
      sql`select count(*)::int as count from drizzle.__drizzle_migrations`
    );
    expect(applied?.count).toBe(journal.entries.length);
    const indexes = await db.execute<{ indexname: string }>(
      sql`select indexname from pg_indexes where schemaname = 'public'`
    );
    expect(indexes.map((row) => row.indexname)).toEqual(
      expect.arrayContaining([
        'orders_number_trgm',
        'order_items_name_trgm',
        'order_items_sku_trgm',
        'customers_active_name_trgm',
        'customers_active_phone_trgm',
      ])
    );
    expect(await db.select().from(productVariants).orderBy(productVariants.id)).toEqual(
      beforeVariants
    );
    expect(await readOrdersWithoutFulfilmentMethod(db)).toEqual(beforeOrders);
    expect(await db.select().from(orderItems).orderBy(orderItems.id)).toEqual(beforeLines);
    expect(
      await db.select().from(productCreateRequests).orderBy(productCreateRequests.productId)
    ).toEqual(beforeKeys);
    expect(await db.select().from(catalogVariantDetails)).toEqual([]);
    const replayed = await createProduct(db, request, catalogWritePolicy);
    expect(replayed.replayed).toBe(true);
    expect(replayed.product).toEqual(legacy.product);
    const newActor = await catalogTenant(db);
    const enriched = await createProduct(
      db,
      {
        actor: newActor,
        idempotencyKey: 'new-catalog-key',
        input: {
          name: 'Enriched product',
          variants: [
            {
              regularPriceMinor: 79900,
              discount: { kind: 'flat', amountMinor: 10000 },
              options: [{ name: 'Material', value: 'Paper' }],
            },
          ],
        },
      },
      catalogWritePolicy
    );
    expect(enriched.product.variants[0]).toMatchObject({
      salePriceMinor: 69900,
      details: { regularPriceMinor: 79900, discount: { kind: 'flat', amountMinor: 10000 } },
    });
    expect(await db.select().from(catalogVariantDetails)).toHaveLength(1);
  });
});
