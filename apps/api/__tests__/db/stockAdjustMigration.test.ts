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
  stockAdjustmentRequests,
  stockMovements,
  workspaces,
} from '@repo/database';
import { and, eq, sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';

import { adjustStock } from '../../src/modules/productManagement/adjustStock';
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

const PREVIOUS_MIGRATION_TAG = '0017_product_create_requests';
const NEW_MIGRATION_PREFIX = '0018_';
const NEW_TABLE = 'stock_adjustment_requests';

/** The number of migrations in the full journal, so the test needs no edit when later ones are added. */
function totalMigrations(): number {
  const journal = JSON.parse(
    readFileSync(path.join(FULL_MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8')
  ) as { entries: unknown[] };
  return journal.entries.length;
}

/** Copies the migrations folder keeping everything up to and including 0017, so 0018 is still pending. */
function copyMigrationsBefore18(): string {
  const target = mkdtempSync(path.join(tmpdir(), 'sd-migrations-'));
  cpSync(FULL_MIGRATIONS_FOLDER, target, { recursive: true });
  const journalPath = path.join(target, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
    entries: { idx: number; tag: string }[];
  };
  journal.entries = journal.entries.filter((entry) => entry.idx <= 17);
  expect(journal.entries.at(-1)?.tag).toBe(PREVIOUS_MIGRATION_TAG);
  writeFileSync(journalPath, JSON.stringify(journal, null, 2));
  for (const file of readdirSync(target)) {
    if (file.startsWith(NEW_MIGRATION_PREFIX)) rmSync(path.join(target, file));
  }
  return target;
}

describe('upgrading 0017 to 0018 (durable stock-adjustment idempotency)', () => {
  let test: TestDatabase;
  let previousFolder: string;

  beforeAll(async () => {
    previousFolder = copyMigrationsBefore18();
    test = await createTestDatabase(previousFolder);
  });
  afterAll(async () => {
    await test?.dispose();
    rmSync(previousFolder, { recursive: true, force: true });
  });

  it('keeps the catalog, orders and stock history, then records and replays an adjustment key', async () => {
    const { db } = test;
    const tableRows = (name: string) =>
      db.execute<{ tablename: string }>(
        sql`select tablename from pg_tables where schemaname = 'public' and tablename = ${name}`
      );
    // Looks up a constraint by name so the test can see whether the upgrade added it.
    const constraintRows = (name: string) =>
      db.execute<{ conname: string }>(
        sql`select conname from pg_constraint where conname = ${name}`
      );
    expect(await tableRows(NEW_TABLE)).toHaveLength(0);
    expect(await constraintRows('stock_movements_key_0')).toHaveLength(0);

    // Synthetic pre-upgrade data: two workspaces with a product, variant, customer, order and a stock movement each.
    const tenant = await inboxTenant(db);
    const outsider = await inboxTenant(db);
    const seller = await orderTenant(db, 10, tenant);
    const stranger = await orderTenant(db, 10, outsider);
    await createOrderBeforeFulfilmentMethod(db, seller, [{ quantity: 2 }]);
    await createOrderBeforeFulfilmentMethod(db, stranger, [{ quantity: 1 }]);
    const admin = await addCatalogMember(db, tenant.workspaceId, WorkspaceRole.ADMIN);
    const outsiderAdmin = await addCatalogMember(db, outsider.workspaceId, WorkspaceRole.ADMIN);
    const [legacyMovement] = await db
      .insert(stockMovements)
      .values({
        workspaceId: tenant.workspaceId,
        variantId: seller.variantId,
        kind: 'adjustment',
        quantity: 3,
        reason: 'Opening count',
        createdByMemberId: admin.memberId,
      })
      .returning();
    await db.insert(stockMovements).values({
      workspaceId: outsider.workspaceId,
      variantId: stranger.variantId,
      kind: 'adjustment',
      quantity: 1,
      reason: 'Opening count',
      createdByMemberId: outsiderAdmin.memberId,
    });
    // Catalog idempotency from 0017 must survive the upgrade too.
    await createProduct(
      db,
      { actor: admin, idempotencyKey: 'pre-upgrade-create', input: productBody() },
      catalogWritePolicy
    );

    // Reads every pre-upgrade table in a stable order so before and after states compare exactly.
    const snapshot = async () => ({
      workspaces: await db.select().from(workspaces).orderBy(workspaces.id),
      customers: await db.select().from(customers).orderBy(customers.id),
      products: await db.select().from(products).orderBy(products.id),
      variants: await db.select().from(productVariants).orderBy(productVariants.id),
      orders: await readOrdersWithoutFulfilmentMethod(db),
      items: await db.select().from(orderItems).orderBy(orderItems.id),
      movements: await db.select().from(stockMovements).orderBy(stockMovements.id),
      createRequests: await db.select().from(productCreateRequests),
    });
    const before = await snapshot();
    expect(before.movements).toHaveLength(2);
    expect(before.createRequests).toHaveLength(1);
    expect(before.variants.length).toBeGreaterThanOrEqual(4);

    await migrate(db, { migrationsFolder: FULL_MIGRATIONS_FOLDER });

    expect(await snapshot()).toEqual(before);
    const applied = await db.execute<{ count: number }>(
      sql`select count(*)::int as count from drizzle.__drizzle_migrations`
    );
    expect(applied[0]?.count).toBe(totalMigrations());
    expect(await tableRows(NEW_TABLE)).toHaveLength(1);
    expect(await constraintRows('stock_movements_key_0')).toHaveLength(1);
    expect(await db.select().from(stockAdjustmentRequests)).toHaveLength(0);
    const security = await db.execute<{ relrowsecurity: boolean }>(
      sql`select relrowsecurity from pg_class where oid = 'public.stock_adjustment_requests'::regclass`
    );
    expect(security[0]?.relrowsecurity).toBe(true);

    // The catalog create key recorded before the upgrade is still known: a different body under it conflicts.
    const createReplay = await createProduct(
      db,
      { actor: admin, idempotencyKey: 'pre-upgrade-create', input: productBody() },
      catalogWritePolicy
    ).catch((error: unknown) => error);
    expect(createReplay).toBeInstanceOf(ProductRequestError);
    expect(createReplay).toMatchObject({ kind: 'idempotency_conflict' });

    // The first adjustment under a key is recorded; the retry replays it and adds nothing.
    const request = {
      actor: admin,
      variantId: seller.variantId,
      idempotencyKey: 'upgrade-adjust-1',
      input: { quantity: 4, reason: 'Recount after upgrade' },
    };
    const first = await adjustStock(db, request, catalogWritePolicy);
    expect(first.replayed).toBe(false);
    expect(first.variant.stock.onHand).toBe(14);
    const afterFirst = await snapshot();
    expect(afterFirst.movements).toHaveLength(3);

    const replayed = await adjustStock(db, request, catalogWritePolicy);
    expect(replayed.replayed).toBe(true);
    expect(replayed.adjustment).toEqual(first.adjustment);
    expect(await snapshot()).toEqual(afterFirst);
    expect(await db.select().from(stockAdjustmentRequests)).toHaveLength(1);

    // The same key with another body is a conflict and writes nothing.
    const conflict = await adjustStock(
      db,
      { ...request, input: { quantity: 5, reason: 'Recount after upgrade' } },
      catalogWritePolicy
    ).catch((error: unknown) => error);
    expect(conflict).toMatchObject({ kind: 'idempotency_conflict' });
    expect(await snapshot()).toEqual(afterFirst);

    // A removal that would take on-hand stock below zero is refused and recorded nowhere.
    const tooMuch = await adjustStock(
      db,
      {
        ...request,
        idempotencyKey: 'upgrade-adjust-2',
        input: { quantity: -1000, reason: 'Write-off' },
      },
      catalogWritePolicy
    ).catch((error: unknown) => error);
    expect(tooMuch).toMatchObject({ kind: 'stock_conflict' });
    expect(await snapshot()).toEqual(afterFirst);

    // The key is scoped to its workspace: another workspace may reuse it for its own variant.
    const other = await adjustStock(
      db,
      {
        actor: outsiderAdmin,
        variantId: stranger.variantId,
        idempotencyKey: 'upgrade-adjust-1',
        input: { quantity: 1, reason: 'Recount after upgrade' },
      },
      catalogWritePolicy
    );
    expect(other.replayed).toBe(false);

    // The new table accepts a record for a pre-upgrade movement, and refuses a cross-workspace one.
    await db.insert(stockAdjustmentRequests).values({
      workspaceId: tenant.workspaceId,
      idempotencyKey: 'legacy-movement-key',
      requestHash: fakeRequestHash(),
      movementId: legacyMovement!.id,
    });
    await expect(
      rejectedPgCode(
        db.insert(stockAdjustmentRequests).values({
          workspaceId: tenant.workspaceId,
          idempotencyKey: 'cross-workspace-key',
          requestHash: fakeRequestHash(),
          movementId: other.adjustment.id,
        })
      )
    ).resolves.toBe(PG_ERROR_CODES.FOREIGN_KEY_VIOLATION);
    const [legacyRecord] = await db
      .select()
      .from(stockAdjustmentRequests)
      .where(
        and(
          eq(stockAdjustmentRequests.workspaceId, tenant.workspaceId),
          eq(stockAdjustmentRequests.idempotencyKey, 'legacy-movement-key')
        )
      );
    expect(legacyRecord?.movementId).toBe(legacyMovement!.id);
  });
});
