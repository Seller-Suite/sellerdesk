import { users } from '@repo/database';
import { sql } from 'drizzle-orm';

import { createTestDatabase, getTestDatabaseUrl, type TestDatabase } from '../utils/testDatabase';

const USER = {
  name: 'Harness User',
  email: 'harness@example.test',
  username: 'harness_user',
};

describe('real-Postgres harness', () => {
  let first: TestDatabase;
  let second: TestDatabase;

  beforeAll(async () => {
    first = await createTestDatabase();
    second = await createTestDatabase();
  });

  afterAll(async () => {
    await first?.dispose();
    await second?.dispose();
  });

  beforeEach(async () => {
    await first.truncateAll();
    await second.truncateAll();
  });

  it('applies the migrations so a repository can write and read a user', async () => {
    const [inserted] = await first.db.insert(users).values(USER).returning();
    expect(inserted?.role).toBe('user');

    const found = await first.db.select().from(users);
    expect(found).toHaveLength(1);
    expect(found[0]?.email).toBe(USER.email);
  });

  it('keeps each test database isolated from the others', async () => {
    await first.db.insert(users).values(USER);
    expect(await second.db.select().from(users)).toHaveLength(0);
  });

  it('empties every table between tests', async () => {
    await first.db.insert(users).values(USER);
    await first.truncateAll();
    expect(await first.db.select().from(users)).toHaveLength(0);
  });

  it('drops its database on dispose', async () => {
    const scratch = await createTestDatabase();
    const { name } = scratch;
    await scratch.dispose();

    const rows = await first.db.execute<{ datname: string }>(
      sql`select datname from pg_database where datname = ${name}`
    );
    expect(rows).toHaveLength(0);
  });
});

describe('getTestDatabaseUrl', () => {
  const url = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

  it('returns a loopback URL', () => {
    expect(getTestDatabaseUrl({ TEST_DATABASE_URL: url })).toBe(url);
  });

  it('fails when the URL is missing', () => {
    expect(() => getTestDatabaseUrl({})).toThrow('TEST_DATABASE_URL is not set');
  });

  it('refuses a URL that equals DATABASE_URL', () => {
    expect(() => getTestDatabaseUrl({ TEST_DATABASE_URL: url, DATABASE_URL: url })).toThrow(
      'must not equal DATABASE_URL'
    );
  });

  it('refuses a non-loopback host', () => {
    expect(() =>
      getTestDatabaseUrl({ TEST_DATABASE_URL: 'postgresql://u:p@db.example.test:5432/postgres' })
    ).toThrow('loopback');
  });

  it.each(['host', 'database'])('refuses a URL that sets the %s query parameter', (parameter) => {
    expect(() =>
      getTestDatabaseUrl({ TEST_DATABASE_URL: `${url}?${parameter}=db.example.test` })
    ).toThrow(`"${parameter}" query parameter`);
  });
});
