import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { WorkspaceRole } from '@repo/contracts';
import {
  customers,
  orderItems,
  productCreateRequests,
  productVariants,
  products,
  workspaces,
} from '@repo/database';
import { and, eq, sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';

import { createProduct } from '../../src/modules/productManagement/createProduct';
import { ProductRequestError } from '../../src/modules/productManagement/errors';
import { catalogWritePolicy } from '../../src/modules/productManagement/policy';
import { inboxTenant } from '../utils/inboxFixtures';
import {
  createOrderBeforeFulfilmentMethod,
  readOrdersWithoutFulfilmentMethod,
} from '../utils/legacyOrders';
import { fakeRequestHash, orderTenant } from '../utils/orderFixtures';
import { addCatalogMember, productBody } from '../utils/productFixtures';
import { PG_ERROR_CODES, rejectedPgCode } from '../utils/pgError';
import {
  createTestDatabase,
  FULL_MIGRATIONS_FOLDER,
  type TestDatabase,
} from '../utils/testDatabase';

const PREVIOUS_MIGRATION_TAG = '0016_order_foundation';
const NEW_MIGRATION_PREFIX = '0017_';
const NEW_TABLE = 'product_create_requests';

/** The number of migrations in the full journal, so the test needs no edit when later ones are added. */
function totalMigrations(): number {
  const journal = JSON.parse(
    readFileSync(path.join(FULL_MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8')
  ) as { entries: unknown[] };
  return journal.entries.length;
}

/** Copies the migrations folder keeping everything up to and including 0016, so 0017 is still pending. */
function copyMigrationsBefore17(): string {
  const target = mkdtempSync(path.join(tmpdir(), 'sd-migrations-'));
  cpSync(FULL_MIGRATIONS_FOLDER, target, { recursive: true });
  const journalPath = path.join(target, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
    entries: { idx: number; tag: string }[];
  };
  journal.entries = journal.entries.filter((entry) => entry.idx <= 16);
  expect(journal.entries.at(-1)?.tag).toBe(PREVIOUS_MIGRATION_TAG);
  writeFileSync(journalPath, JSON.stringify(journal, null, 2));
  for (const file of readdirSync(target)) {
    if (file.startsWith(NEW_MIGRATION_PREFIX)) rmSync(path.join(target, file));
  }
  return target;
}

describe('upgrading 0016 to 0017 (durable product-create idempotency)', () => {
  let test: TestDatabase;
  let previousFolder: string;

  beforeAll(async () => {
    previousFolder = copyMigrationsBefore17();
    test = await createTestDatabase(previousFolder);
  });
  afterAll(async () => {
    await test?.dispose();
    rmSync(previousFolder, { recursive: true, force: true });
  });

  it('keeps existing catalog and order rows, then records and replays a create key', async () => {
    const { db } = test;
    // Looks up a public table by name so the test can see whether the upgrade created it.
    const tableRows = (name: string) =>
      db.execute<{ tablename: string }>(
        sql`select tablename from pg_tables where schemaname = 'public' and tablename = ${name}`
      );
    expect(await tableRows(NEW_TABLE)).toHaveLength(0);

    // Synthetic pre-upgrade data: two workspaces, each with a product, a variant, a customer and an order.
    const tenant = await inboxTenant(db);
    const outsider = await inboxTenant(db);
    const seller = await orderTenant(db, 10, tenant);
    const stranger = await orderTenant(db, 10, outsider);
    await createOrderBeforeFulfilmentMethod(db, seller, [{ quantity: 2 }]);
    await createOrderBeforeFulfilmentMethod(db, stranger, [{ quantity: 1 }]);
    const admin = await addCatalogMember(db, tenant.workspaceId, WorkspaceRole.ADMIN);
    const [legacyVariant] = await db
      .select()
      .from(productVariants)
      .where(eq(productVariants.id, seller.variantId));

    // Reads every pre-upgrade table in a stable order so before and after states compare exactly.
    const snapshot = async () => ({
      workspaces: await db.select().from(workspaces).orderBy(workspaces.id),
      customers: await db.select().from(customers).orderBy(customers.id),
      products: await db.select().from(products).orderBy(products.id),
      variants: await db.select().from(productVariants).orderBy(productVariants.id),
      orders: await readOrdersWithoutFulfilmentMethod(db),
      items: await db.select().from(orderItems).orderBy(orderItems.id),
    });
    const before = await snapshot();
    expect(before.products).toHaveLength(2);
    expect(before.variants).toHaveLength(2);
    expect(before.orders).toHaveLength(2);
    expect(before.items).toHaveLength(2);

    await migrate(db, { migrationsFolder: FULL_MIGRATIONS_FOLDER });

    expect(await snapshot()).toEqual(before);
    const applied = await db.execute<{ count: number }>(
      sql`select count(*)::int as count from drizzle.__drizzle_migrations`
    );
    expect(applied[0]?.count).toBe(totalMigrations());
    expect(await tableRows(NEW_TABLE)).toHaveLength(1);
    expect(await db.select().from(productCreateRequests)).toHaveLength(0);
    const security = await db.execute<{ relrowsecurity: boolean }>(
      sql`select relrowsecurity from pg_class where oid = 'public.product_create_requests'::regclass`
    );
    expect(security[0]?.relrowsecurity).toBe(true);

    // The first create under a key is recorded; the retry replays the same product and adds nothing.
    const idempotencyKey = 'upgrade-key-1';
    const input = productBody();
    const request = { actor: admin, idempotencyKey, input };
    const created = await createProduct(db, request, catalogWritePolicy);
    expect(created.replayed).toBe(false);
    const afterCreate = await snapshot();
    expect(afterCreate.products).toHaveLength(3);
    expect(afterCreate.variants).toHaveLength(4);
    expect(await db.select().from(productCreateRequests)).toHaveLength(1);

    const replayed = await createProduct(db, request, catalogWritePolicy);
    expect(replayed.replayed).toBe(true);
    expect(replayed.product).toEqual(created.product);
    expect(await snapshot()).toEqual(afterCreate);
    expect(await db.select().from(productCreateRequests)).toHaveLength(1);

    // The same key with another body is a conflict and writes nothing.
    await expect(
      createProduct(
        db,
        { ...request, input: productBody({ name: 'Linen shirt' }) },
        catalogWritePolicy
      )
    ).rejects.toMatchObject({ kind: 'idempotency_conflict' });
    expect(await snapshot()).toEqual(afterCreate);

    // A SKU taken by a pre-upgrade variant is still refused, with nothing saved.
    const taken = productBody({
      variants: [{ label: 'Clash', sku: legacyVariant!.sku, salePriceMinor: 5000 }],
    });
    const refusal = await createProduct(
      db,
      { actor: admin, idempotencyKey: 'upgrade-key-2', input: taken },
      catalogWritePolicy
    ).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(ProductRequestError);
    expect(refusal).toMatchObject({ kind: 'sku_conflict' });
    expect(await snapshot()).toEqual(afterCreate);
    expect(await db.select().from(productCreateRequests)).toHaveLength(1);

    // The key is scoped to its workspace: another workspace may reuse it for its own product.
    const outsiderAdmin = await addCatalogMember(db, outsider.workspaceId, WorkspaceRole.ADMIN);
    const other = await createProduct(
      db,
      { actor: outsiderAdmin, idempotencyKey, input: productBody() },
      catalogWritePolicy
    );
    expect(other.replayed).toBe(false);
    expect(other.product.id).not.toBe(created.product.id);

    // The new table accepts a record for a pre-upgrade product, and refuses a cross-workspace one.
    await db.insert(productCreateRequests).values({
      workspaceId: tenant.workspaceId,
      idempotencyKey: 'legacy-product-key',
      requestHash: fakeRequestHash(),
      productId: seller.productId,
    });
    await expect(
      rejectedPgCode(
        db.insert(productCreateRequests).values({
          workspaceId: tenant.workspaceId,
          idempotencyKey: 'cross-workspace-key',
          requestHash: fakeRequestHash(),
          productId: stranger.productId,
        })
      )
    ).resolves.toBe(PG_ERROR_CODES.FOREIGN_KEY_VIOLATION);
    const [legacyRecord] = await db
      .select()
      .from(productCreateRequests)
      .where(
        and(
          eq(productCreateRequests.workspaceId, tenant.workspaceId),
          eq(productCreateRequests.idempotencyKey, 'legacy-product-key')
        )
      );
    expect(legacyRecord?.productId).toBe(seller.productId);
  });
});
