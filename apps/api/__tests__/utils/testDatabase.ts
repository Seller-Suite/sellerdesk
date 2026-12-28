import { randomBytes } from 'node:crypto';
import path from 'node:path';

import { createDatabase, type Database } from '@repo/database';
import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const OVERRIDING_QUERY_PARAMETERS = ['host', 'hostaddr', 'port', 'database', 'dbname'];
const MIGRATIONS_FOLDER = path.resolve(__dirname, '../../../../packages/database/drizzle');

export const FULL_MIGRATIONS_FOLDER = MIGRATIONS_FOLDER;

export type TestDatabase = {
  db: Database;
  /** The Drizzle client's raw connection string for this database, so a test can migrate it further. */
  url: string;
  name: string;
  /** Empties every table in the public schema and restarts identities. */
  truncateAll: () => Promise<void>;
  /** Closes the connection and drops the database. */
  dispose: () => Promise<void>;
};

/** Reads TEST_DATABASE_URL and refuses anything that is not a loopback Postgres, or that equals DATABASE_URL. */
export function getTestDatabaseUrl(source: Record<string, string | undefined> = process.env) {
  const url = source.TEST_DATABASE_URL;
  if (!url) {
    throw new Error(
      'TEST_DATABASE_URL is not set. Start a local Postgres and set it, for example postgresql://postgres:postgres@127.0.0.1:54322/postgres (see apps/api/.env.example).'
    );
  }
  if (source.DATABASE_URL && source.DATABASE_URL === url) {
    throw new Error('TEST_DATABASE_URL must not equal DATABASE_URL.');
  }
  const parsed = new URL(url);
  if (!LOOPBACK_HOSTS.has(parsed.hostname)) {
    throw new Error(
      'TEST_DATABASE_URL must point at a loopback host; tests create and drop databases.'
    );
  }
  // The driver lets these query parameters override the URL's host and database.
  for (const parameter of OVERRIDING_QUERY_PARAMETERS) {
    if (parsed.searchParams.has(parameter)) {
      throw new Error(`TEST_DATABASE_URL must not set the "${parameter}" query parameter.`);
    }
  }
  return url;
}

/** Returns the admin URL with its database name replaced. */
function withDatabaseName(url: string, name: string) {
  const next = new URL(url);
  next.pathname = `/${name}`;
  return next.toString();
}

/** Creates a fresh database, applies every migration (or those in `migrationsFolder`) to it, and returns a handle that drops it on dispose. */
export async function createTestDatabase(
  migrationsFolder: string = MIGRATIONS_FOLDER
): Promise<TestDatabase> {
  const adminUrl = getTestDatabaseUrl();
  const name = `sd_test_${randomBytes(6).toString('hex')}`;
  const admin = createDatabase(adminUrl);
  try {
    await admin.db.execute(sql.raw(`create database "${name}"`));
  } catch (error) {
    await admin.close();
    throw error;
  }

  const url = withDatabaseName(adminUrl, name);
  const database = createDatabase(url);
  try {
    await migrate(database.db, { migrationsFolder });
  } catch (error) {
    await database.close();
    await admin.db.execute(sql.raw(`drop database "${name}" with (force)`));
    await admin.close();
    throw error;
  }

  // Empties every table so each test starts from the migrated, empty schema.
  async function truncateAll() {
    const rows = await database.db.execute<{ tablename: string }>(
      sql`select tablename from pg_tables where schemaname = 'public'`
    );
    if (rows.length === 0) return;
    const tables = rows.map((row) => `"${row.tablename}"`).join(', ');
    await database.db.execute(sql.raw(`truncate table ${tables} restart identity cascade`));
  }

  // Closes both connections and drops the per-run database.
  async function dispose() {
    await database.close();
    await admin.db.execute(sql.raw(`drop database "${name}" with (force)`));
    await admin.close();
  }

  return { db: database.db, url, name, truncateAll, dispose };
}
