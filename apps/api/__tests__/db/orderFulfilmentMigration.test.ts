import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { orderItems, orders } from '@repo/database';
import { eq, sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';

import { createOrderBeforeFulfilmentMethod } from '../utils/legacyOrders';
import { buildOrder, orderTenant } from '../utils/orderFixtures';
import { PG_ERROR_CODES, rejectedPg } from '../utils/pgError';
import {
  createTestDatabase,
  FULL_MIGRATIONS_FOLDER,
  type TestDatabase,
} from '../utils/testDatabase';

const PREVIOUS_MIGRATION_TAG = '0020_catalog_options_discounts';
const FULFILMENT_MIGRATION_PREFIX = '0021_';

/** Copies the migrations folder keeping everything before the fulfilment-method migration, so it is still pending. */
function copyMigrationsBeforeFulfilmentMethod(): string {
  const target = mkdtempSync(path.join(tmpdir(), 'sd-migrations-'));
  cpSync(FULL_MIGRATIONS_FOLDER, target, { recursive: true });
  const journalPath = path.join(target, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
    entries: { idx: number; tag: string }[];
  };
  journal.entries = journal.entries.filter((entry) => entry.idx <= 20);
  expect(journal.entries.at(-1)?.tag).toBe(PREVIOUS_MIGRATION_TAG);
  writeFileSync(journalPath, JSON.stringify(journal, null, 2));
  for (const file of readdirSync(target)) {
    if (file.startsWith(FULFILMENT_MIGRATION_PREFIX)) rmSync(path.join(target, file));
  }
  return target;
}

describe('upgrading 0020 to 0021 (order fulfilment method)', () => {
  let test: TestDatabase;
  let previousFolder: string;

  beforeAll(async () => {
    previousFolder = copyMigrationsBeforeFulfilmentMethod();
    test = await createTestDatabase(previousFolder);
  });
  afterAll(async () => {
    await test?.dispose();
    rmSync(previousFolder, { recursive: true, force: true });
  });

  it('turns every existing order into a courier order that keeps its address, then accepts address-free ones', async () => {
    const { db } = test;
    const before = await db.execute<{ column_name: string }>(
      sql`select column_name from information_schema.columns where table_name = 'orders' and column_name = 'fulfilment_method'`
    );
    expect(before).toHaveLength(0);

    const tenant = await orderTenant(db);
    const built = buildOrder(tenant);
    const { order: values } = built;
    // Written with raw SQL: the current schema names a column that the previous database does not have yet.
    const existing = await createOrderBeforeFulfilmentMethod(db, tenant);

    await migrate(db, { migrationsFolder: FULL_MIGRATIONS_FOLDER });

    const [upgraded] = await db.select().from(orders).where(eq(orders.id, existing));
    expect(upgraded).toMatchObject({
      fulfilmentMethod: 'courier',
      shipRecipientName: values.shipRecipientName,
      shipLine1: values.shipLine1,
      shipCity: values.shipCity,
      shipCountry: values.shipCountry,
    });

    const second = buildOrder(tenant);
    const insertPickup = (withAddress: boolean) =>
      db.transaction(async (tx) => {
        const sequence = await tx.execute<{ allocate_order_sequence: number }>(
          sql`select allocate_order_sequence(${tenant.workspaceId}::uuid)`
        );
        const [row] = await tx
          .insert(orders)
          .values({
            ...second.order,
            orderSequence: sequence[0]!.allocate_order_sequence,
            idempotencyKey: `pickup-${withAddress}`,
            fulfilmentMethod: 'pickup',
            ...(withAddress
              ? {}
              : {
                  shipRecipientName: null,
                  shipPhone: null,
                  shipLine1: null,
                  shipCity: null,
                  shipState: null,
                  shipPostalCode: null,
                  shipCountry: null,
                }),
          })
          .returning();
        await tx.insert(orderItems).values(second.items(row!.id));
        return row!;
      });
    expect((await rejectedPg(insertPickup(true))).constraint).toBe('orders_address_by_method');
    expect((await rejectedPg(insertPickup(true))).code).toBe(PG_ERROR_CODES.CHECK_VIOLATION);
    expect((await insertPickup(false)).fulfilmentMethod).toBe('pickup');
  });
});
