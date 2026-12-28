import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { customers, inboxConversations, orders, orderItems } from '@repo/database';
import { eq, sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';

import { receive } from '../../src/modules/inbox/messages';
import { inboxTenant } from '../utils/inboxFixtures';
import { buildOrder, orderTenant } from '../utils/orderFixtures';
import { PG_ERROR_CODES, rejectedPgCode } from '../utils/pgError';
import {
  createTestDatabase,
  FULL_MIGRATIONS_FOLDER,
  type TestDatabase,
} from '../utils/testDatabase';

/** The number of migrations in the full journal, so the test needs no edit when later ones are added. */
function totalMigrations(): number {
  const journal = JSON.parse(
    readFileSync(path.join(FULL_MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8')
  ) as { entries: unknown[] };
  return journal.entries.length;
}

const PREVIOUS_MIGRATION_TAG = '0015_inbox_outbound_attempts';

/** Copies the migrations folder keeping everything up to and including the previous migration, so 0016 is still pending. */
function copyMigrationsBefore16(): string {
  const target = mkdtempSync(path.join(tmpdir(), 'sd-migrations-'));
  cpSync(FULL_MIGRATIONS_FOLDER, target, { recursive: true });
  const journalPath = path.join(target, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
    entries: { idx: number; tag: string }[];
  };
  journal.entries = journal.entries.filter((entry) => entry.idx <= 15);
  expect(journal.entries.at(-1)?.tag).toBe(PREVIOUS_MIGRATION_TAG);
  writeFileSync(journalPath, JSON.stringify(journal, null, 2));
  for (const file of readdirSync(target)) {
    if (file.startsWith('0016_')) rmSync(path.join(target, file));
  }
  return target;
}

describe('upgrading 0015 to 0016 (order foundation)', () => {
  let test: TestDatabase;
  let previousFolder: string;

  beforeAll(async () => {
    previousFolder = copyMigrationsBefore16();
    test = await createTestDatabase(previousFolder);
  });
  afterAll(async () => {
    await test?.dispose();
    rmSync(previousFolder, { recursive: true, force: true });
  });

  it('keeps existing inbox rows and then accepts orders linked to them', async () => {
    const { db } = test;
    const before = await db.execute<{ tablename: string }>(
      sql`select tablename from pg_tables where schemaname = 'public' and tablename in ('orders','products')`
    );
    expect(before).toHaveLength(0);

    const tenant = await inboxTenant(db);
    const outsider = await inboxTenant(db);
    const first = await receive(tenant.workspaceId, db, {
      channelId: tenant.channelId,
      providerMessageId: 'seed-1',
      kind: 'text',
      origin: 'customer',
      content: 'Hello',
      identityRef: '919999999999',
      providerCreatedAt: new Date(Date.now() - 1000),
    });
    if (first.status !== 'inserted') throw new Error('Seed failed');
    const [seededCustomer] = await db
      .insert(customers)
      .values({ workspaceId: tenant.workspaceId, displayName: 'Seeded Customer' })
      .returning();
    const customersBefore = await db.select().from(customers);
    const conversationsBefore = await db.select().from(inboxConversations);

    await migrate(db, { migrationsFolder: FULL_MIGRATIONS_FOLDER });

    expect(await db.select().from(customers)).toEqual(customersBefore);
    expect(await db.select().from(inboxConversations)).toEqual(conversationsBefore);
    const applied = await db.execute<{ count: number }>(
      sql`select count(*)::int as count from drizzle.__drizzle_migrations`
    );
    expect(applied[0]?.count).toBe(totalMigrations());

    const seller = await orderTenant(db, 10, tenant);
    const built = buildOrder({ ...seller, customerId: seededCustomer!.id });
    await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(orders)
        .values({ ...built.order, orderSequence: 1, conversationId: first.conversationId })
        .returning();
      await tx.insert(orderItems).values(built.items(row!.id));
    });
    const [linked] = await db
      .select()
      .from(orders)
      .where(eq(orders.workspaceId, tenant.workspaceId));
    expect(linked).toMatchObject({
      conversationId: first.conversationId,
      orderNumber: 'ORD-000001',
    });

    const stranger = await orderTenant(db, 10, outsider);
    const crossTenant = buildOrder(stranger);
    await expect(
      rejectedPgCode(
        db.insert(orders).values({
          ...crossTenant.order,
          orderSequence: 1,
          conversationId: first.conversationId,
        })
      )
    ).resolves.toBe(PG_ERROR_CODES.FOREIGN_KEY_VIOLATION);
  });
});
