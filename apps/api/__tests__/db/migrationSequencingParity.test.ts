import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';

import { disposeOwnedOrThrow } from '../utils/disposeOwned';
import {
  createTestDatabase,
  FULL_MIGRATIONS_FOLDER,
  type TestDatabase,
} from '../utils/testDatabase';

/**
 * Real-Postgres checks of migration sequencing. Run with `pnpm test:db` against a LOOPBACK, DISPOSABLE Postgres
 * you own (TEST_DATABASE_URL). Every database here is created with a random name and dropped afterwards, and the
 * suite never connects to any other database.
 *
 * The folder under test is the real Drizzle folder unless MIGRATION_SEQUENCING_FOLDER names another one (for example
 * an extracted `git archive`). The suite fails, and does not skip, when TEST_DATABASE_URL is unset or not loopback.
 *
 * Parity suite (0023 assignment revision, 0024 WhatsApp connect actor, upgraded from the legacy cutoffs 22 and 23 to
 * whatever the head is):
 * - Real folder (MIGRATION_SEQUENCING_FOLDER unset): it always runs, and it fails if the journal lacks 0023 or 0024
 *   under those tags.
 * - MIGRATION_SEQUENCING_FOLDER set: it runs if that folder holds both entries under those tags, and is skipped
 *   otherwise (for example an older archive).
 * The synthetic `when` ordering suite below it is never skipped.
 *
 * Cleanup: every database is registered as soon as it is created and every database and temporary directory the suite
 * created is attempted at the end. If any cannot be removed, the failure names those exact databases and paths and
 * nothing else; it never suggests removing databases by name pattern, since other runs may own similar names.
 *
 * This assigns and applies no new number. See docs/migration-sequencing/central-test-harness.md.
 */
type JournalFile = {
  entries: { idx: number; tag: string; when: number; version: string; breakpoints: boolean }[];
};

/** Reads an optional setting. It takes the source as a parameter so it stays out of turbo's env list. */
function harnessSetting(name: string, source: Record<string, string | undefined> = process.env) {
  return source[name];
}

const FOLDER = harnessSetting('MIGRATION_SEQUENCING_FOLDER') ?? FULL_MIGRATIONS_FOLDER;
/** The migrations that have actually merged above 0022, read from main at 94810b1b. */
const ACTUAL_CHAIN = [
  { idx: 23, tag: '0023_inbox_assignment_revision' },
  { idx: 24, tag: '0024_inbox_connect_attempt_actor_user' },
];
/** The legacy databases an upgrade starts from: the heads before 0023 and before 0024. */
const LEGACY_CUTOFFS = [22, 23];

/** Reads a folder's journal. */
function readJournal(folder: string): JournalFile {
  return JSON.parse(
    readFileSync(path.join(folder, 'meta', '_journal.json'), 'utf8')
  ) as JournalFile;
}

/** Copies a migrations folder to a new temporary directory, keeping journal entries up to `upToIdx` and their SQL. */
function copyUpTo(source: string, upToIdx: number): string {
  const target = path.join(mkdtempSync(path.join(tmpdir(), 'sd-migseq-db-')), 'drizzle');
  cpSync(source, target, { recursive: true });
  const journal = readJournal(target);
  for (const entry of journal.entries.filter((candidate) => candidate.idx > upToIdx)) {
    rmSync(path.join(target, `${entry.tag}.sql`), { force: true });
  }
  journal.entries = journal.entries.filter((entry) => entry.idx <= upToIdx);
  writeFileSync(path.join(target, 'meta', '_journal.json'), JSON.stringify(journal, null, 2));
  return target;
}

/** Appends a made-up one-table migration to a folder copy, with the idx, tag and `when` given. */
function appendProbe(folder: string, idx: number, tag: string, when: number, table: string) {
  const journal = readJournal(folder);
  journal.entries.push({ idx, tag, when, version: '7', breakpoints: true });
  writeFileSync(path.join(folder, 'meta', '_journal.json'), JSON.stringify(journal, null, 2));
  writeFileSync(
    path.join(folder, `${tag}.sql`),
    `CREATE TABLE "${table}" ("id" uuid PRIMARY KEY NOT NULL);`
  );
}

/** Lists the public tables of a database. */
async function publicTables(test: TestDatabase): Promise<string[]> {
  const rows = await test.db.execute<{ tablename: string }>(
    sql`select tablename from pg_tables where schemaname = 'public' order by tablename`
  );
  return rows.map((row) => row.tablename);
}

/** Reads a catalog fingerprint of everything a migration can change, in a stable order. */
async function fingerprint(test: TestDatabase) {
  const run = async (query: ReturnType<typeof sql>) => [...(await test.db.execute(query))];
  return {
    columns: await run(sql`
      select table_name, column_name, data_type, is_nullable, column_default
        from information_schema.columns where table_schema = 'public' order by table_name, column_name`),
    constraints: await run(sql`
      select conrelid::regclass::text as relation, conname, pg_get_constraintdef(oid) as definition
        from pg_constraint where connamespace = 'public'::regnamespace order by relation, conname`),
    indexes: await run(sql`
      select tablename, indexname, indexdef from pg_indexes where schemaname = 'public' order by tablename, indexname`),
    triggers: await run(sql`
      select tgrelid::regclass::text as relation, tgname, pg_get_triggerdef(oid) as definition
        from pg_trigger where not tgisinternal order by relation, tgname`),
    functions: await run(sql`
      select proname, pg_get_function_arguments(oid) as arguments, md5(prosrc) as source_md5
        from pg_proc where pronamespace = 'public'::regnamespace order by proname, arguments`),
  };
}

/** Reads the applied-migration rows Drizzle recorded, in apply order. */
async function appliedRows(test: TestDatabase) {
  const rows = await test.db.execute<{ hash: string; created_at: string }>(
    sql`select hash, created_at from drizzle.__drizzle_migrations order by id`
  );
  return rows.map((row) => ({ hash: row.hash, createdAt: Number(row.created_at) }));
}

const journal = readJournal(FOLDER);
const hasActualChain = ACTUAL_CHAIN.every((item) => journal.entries[item.idx]?.tag === item.tag);
// Only an explicitly chosen alternate folder may skip this suite. The real folder must hold the recorded chain.
const describeActualChain =
  hasActualChain || harnessSetting('MIGRATION_SEQUENCING_FOLDER') === undefined
    ? describe
    : describe.skip;

describeActualChain('fresh and forward-upgrade parity across the actual migration chain', () => {
  let fresh: TestDatabase;
  const upgraded = new Map<number, TestDatabase>();
  const rowsAtCutoff = new Map<number, { hash: string; createdAt: number }[]>();
  const folders: string[] = [];

  it('is run against a journal that holds the actual 0023 and 0024 entries under their tags', () => {
    expect(hasActualChain).toBe(true);
  });

  beforeAll(async () => {
    if (!hasActualChain) return;
    fresh = await createTestDatabase(FOLDER);
    for (const cut of LEGACY_CUTOFFS) {
      const legacyFolder = copyUpTo(FOLDER, cut);
      folders.push(legacyFolder);
      const database = await createTestDatabase(legacyFolder);
      // Registered at once, so a failure in the steps below still drops this database in afterAll.
      upgraded.set(cut, database);
      rowsAtCutoff.set(cut, await appliedRows(database));
      await migrate(database.db, { migrationsFolder: FOLDER });
    }
  });
  afterAll(async () => {
    await disposeOwnedOrThrow([fresh, ...upgraded.values()], folders);
  });

  it('records only idx 0 to the cutoff on each legacy database before it is upgraded', () => {
    for (const cut of LEGACY_CUTOFFS) {
      const expected = journal.entries
        .filter((entry) => entry.idx <= cut)
        .map((entry) => entry.when);
      expect(rowsAtCutoff.get(cut)?.map((row) => row.createdAt)).toEqual(expected);
    }
  });

  it('gives a database upgraded from each cutoff the same catalog as one built fresh at the head', async () => {
    const expected = await fingerprint(fresh);
    for (const cut of LEGACY_CUTOFFS) {
      expect(await fingerprint(upgraded.get(cut) as TestDatabase)).toEqual(expected);
    }
  });

  it('records the whole journal, in order and with its whens, on the fresh and every upgraded database', async () => {
    const freshRows = await appliedRows(fresh);
    expect(freshRows.map((row) => row.createdAt)).toEqual(
      journal.entries.map((entry) => entry.when)
    );
    for (const cut of LEGACY_CUTOFFS) {
      expect(await appliedRows(upgraded.get(cut) as TestDatabase)).toEqual(freshRows);
    }
  });

  it('has the assignment revision and the WhatsApp actor column on every path', async () => {
    const wanted = async (test: TestDatabase) => [
      ...(await test.db.execute(sql`
          select table_name, column_name, is_nullable from information_schema.columns
           where table_schema = 'public'
             and ((table_name = 'inbox_conversations' and column_name = 'assignment_revision')
               or (table_name = 'inbox_connect_attempts' and column_name = 'actor_user_id'))
           order by table_name`)),
    ];
    const expected = [
      { table_name: 'inbox_connect_attempts', column_name: 'actor_user_id', is_nullable: 'YES' },
      { table_name: 'inbox_conversations', column_name: 'assignment_revision', is_nullable: 'NO' },
    ];
    expect(await wanted(fresh)).toEqual(expected);
    for (const database of upgraded.values()) expect(await wanted(database)).toEqual(expected);
  });

  it('does not run any migration a second time when the same folder is migrated again', async () => {
    for (const database of upgraded.values()) {
      const rowsBefore = await appliedRows(database);
      await migrate(database.db, { migrationsFolder: FOLDER });
      expect(await appliedRows(database)).toEqual(rowsBefore);
    }
  });
});

describe('journal when ordering against the real migrator (synthetic probe tables only)', () => {
  const folders: string[] = [];
  const databases: TestDatabase[] = [];
  afterAll(async () => {
    await disposeOwnedOrThrow(databases, folders);
  });

  /** Builds the real 0000 to 0022 chain plus a made-up probe at idx 23, in a throwaway folder. */
  function baseWithProbeB(whenOffset: number) {
    const folder = copyUpTo(FULL_MIGRATIONS_FOLDER, 22);
    folders.push(folder);
    const head = readJournal(folder).entries.at(-1)?.when ?? 0;
    appendProbe(folder, 23, '0023_synthetic_probe_b', head + whenOffset, 'synthetic_probe_b');
    return { folder, head };
  }

  it('skips a synthetic migration whose when is not above the newest applied one, without an error', async () => {
    const { folder, head } = baseWithProbeB(2000);
    const database = await createTestDatabase(folder);
    databases.push(database);
    appendProbe(folder, 24, '0024_synthetic_probe_a', head + 1000, 'synthetic_probe_a');
    await migrate(database.db, { migrationsFolder: folder });
    const tables = await publicTables(database);
    expect(tables).toContain('synthetic_probe_b');
    expect(tables).not.toContain('synthetic_probe_a');
  });

  it('applies the same synthetic migration once its when is above the newest applied one', async () => {
    const { folder, head } = baseWithProbeB(2000);
    const database = await createTestDatabase(folder);
    databases.push(database);
    appendProbe(folder, 24, '0024_synthetic_probe_a', head + 3000, 'synthetic_probe_a');
    await migrate(database.db, { migrationsFolder: folder });
    expect(await publicTables(database)).toContain('synthetic_probe_a');
  });
});
