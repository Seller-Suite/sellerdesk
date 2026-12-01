import { getTableConfig } from 'drizzle-orm/pg-core';

import { createDatabase } from '../src/client';
import { users } from '../src/schema';

describe('createDatabase', () => {
  it('creates a lazy client that does not connect until queried', async () => {
    const { db, close } = createDatabase('postgres://user:pass@localhost:5432/example');

    expect(db).toBeDefined();
    await close();
  });
});

describe('users table', () => {
  it('declares the expected columns, a unique email index and a normalized-email check', () => {
    const config = getTableConfig(users);

    expect(config.name).toBe('users');
    expect(config.columns.map((column) => column.name)).toEqual([
      'id',
      'name',
      'email',
      'created_at',
    ]);
    expect(config.indexes.map((index) => index.config.name)).toEqual(['users_email_unique']);
    expect(config.indexes[0]?.config.unique).toBe(true);
    expect(config.checks.map((constraint) => constraint.name)).toEqual(['users_email_normalized']);
  });
});
