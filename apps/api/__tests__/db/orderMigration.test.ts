import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { customers, orders, orderItems } from '@repo/database';
import { eq, sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';

import { inboxTenant } from '../utils/inboxFixtures';
import { buildOrder, orderTenant } from '../utils/orderFixtures';
import { PG_ERROR_CODES, rejectedPgCode } from '../utils/pgError';
import {
  createTestDatabase,
  FULL_MIGRATIONS_FOLDER,
  type TestDatabase,
} from '../utils/testDatabase';

/** The inbox_conversations column that migration 0023 added, which a 0015 database does not have. */
const COLUMN_ADDED_AFTER_0015 = 'assignment_revision';

/**
 * Writes one customer conversation the way the 0015 code did: a contact, a conversation projected from one incoming
 * message, and that message. Raw SQL, because the current ORM and receive() name columns a 0015 database lacks.
 */
async function seedLegacyConversation(
  db: TestDatabase['db'],
  workspaceId: string,
  channelId: string
) {
  const receivedAt = new Date(Date.now() - 1000).toISOString();
  const [contact] = await db.execute<{ id: string }>(sql`
    insert into inbox_contacts (workspace_id, channel_id, identity_ref, phone_e164)
    values (${workspaceId}, ${channelId}, '919999999999', '+919999999999') returning id
  `);
  const [conversation] = await db.execute<{ id: string }>(sql`
    insert into inbox_conversations (workspace_id, channel_id, contact_id, sort_at) values (${workspaceId}, ${channelId}, ${contact!.id}, ${receivedAt}) returning id
  `);
  await db.execute(sql`
    insert into inbox_messages (workspace_id, channel_id, conversation_id, seq, provider_message_id, direction, origin, kind, content, provider_created_at, received_at)
    values (${workspaceId}, ${channelId}, ${conversation!.id}, nextval('inbox_item_seq'), 'seed-1', 'incoming', 'customer', 'text', 'Hello', ${receivedAt}, ${receivedAt})
  `);
  await db.execute(sql`
    update inbox_conversations set
      last_incoming_at = ${receivedAt}, last_incoming_seq = (select seq from inbox_messages where conversation_id = ${conversation!.id}),
      needs_action_auto = true, needs_action = true, needs_action_reason = 'customer_waiting',
      last_message_kind = 'text', last_message_direction = 'incoming', last_message_preview = 'Hello', search_text = 'Hello', version = version + 1
    where id = ${conversation!.id}
  `);
  return conversation!.id;
}

/** Reads every row of an inbox table as plain column values, in a stable order, optionally leaving out one column. */
async function readInboxRows(db: TestDatabase['db'], table: string, omit?: string) {
  const rows = await db.execute<Record<string, unknown>>(
    sql`select * from ${sql.identifier(table)} order by id`
  );
  return rows.map((row) =>
    Object.fromEntries(Object.entries(row).filter(([name]) => name !== omit))
  );
}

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
    const conversationId = await seedLegacyConversation(db, tenant.workspaceId, tenant.channelId);
    const [seededCustomer] = await db
      .insert(customers)
      .values({ workspaceId: tenant.workspaceId, displayName: 'Seeded Customer' })
      .returning();
    const customersBefore = await db.select().from(customers);
    const conversationsBefore = await readInboxRows(db, 'inbox_conversations');
    const contactsBefore = await readInboxRows(db, 'inbox_contacts');
    const messagesBefore = await readInboxRows(db, 'inbox_messages');
    expect(conversationsBefore).toHaveLength(1);
    expect(conversationsBefore[0]).not.toHaveProperty(COLUMN_ADDED_AFTER_0015);

    await migrate(db, { migrationsFolder: FULL_MIGRATIONS_FOLDER });

    expect(await db.select().from(customers)).toEqual(customersBefore);
    // Every legacy value survives; the only difference is the later migration's column, which backfills to zero.
    expect(await readInboxRows(db, 'inbox_conversations', COLUMN_ADDED_AFTER_0015)).toEqual(
      conversationsBefore
    );
    expect(await readInboxRows(db, 'inbox_contacts')).toEqual(contactsBefore);
    expect(await readInboxRows(db, 'inbox_messages')).toEqual(messagesBefore);
    expect(
      (await readInboxRows(db, 'inbox_conversations')).map((row) => row[COLUMN_ADDED_AFTER_0015])
    ).toEqual([0]);
    const applied = await db.execute<{ count: number }>(
      sql`select count(*)::int as count from drizzle.__drizzle_migrations`
    );
    expect(applied[0]?.count).toBe(totalMigrations());

    const seller = await orderTenant(db, 10, tenant);
    const built = buildOrder({ ...seller, customerId: seededCustomer!.id });
    await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(orders)
        .values({ ...built.order, orderSequence: 1, conversationId })
        .returning();
      await tx.insert(orderItems).values(built.items(row!.id));
    });
    const [linked] = await db
      .select()
      .from(orders)
      .where(eq(orders.workspaceId, tenant.workspaceId));
    expect(linked).toMatchObject({
      conversationId,
      orderNumber: 'ORD-000001',
    });

    const stranger = await orderTenant(db, 10, outsider);
    const crossTenant = buildOrder(stranger);
    await expect(
      rejectedPgCode(
        db.insert(orders).values({
          ...crossTenant.order,
          orderSequence: 1,
          conversationId,
        })
      )
    ).resolves.toBe(PG_ERROR_CODES.FOREIGN_KEY_VIOLATION);
  });
});
