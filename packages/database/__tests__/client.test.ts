import { UserRole } from '@repo/contracts';
import { getTableConfig } from 'drizzle-orm/pg-core';

import { createDatabase } from '../src/client';
import { accounts, sessions, users, verifications } from '../src/schema';

describe('createDatabase', () => {
  it('creates a lazy client that does not connect until queried', async () => {
    const { db, close } = createDatabase('postgres://user:pass@localhost:5432/example');

    expect(db).toBeDefined();
    await close();
  });
});

describe('auth schema', () => {
  it('uses one users table with a unique email address', () => {
    const config = getTableConfig(users);

    expect(config.name).toBe('users');
    expect(config.columns.map((column) => column.name)).toEqual([
      'id',
      'name',
      'email',
      'username',
      'email_verified',
      'image',
      'role',
      'created_at',
      'updated_at',
    ]);
    expect(users.email.isUnique).toBe(true);
    expect(users.role.default).toBe(UserRole.USER);
    expect(users.role.notNull).toBe(true);
    expect(config.enableRLS).toBe(true);
  });

  it.each([
    ['accounts', accounts],
    ['sessions', sessions],
  ] as const)('links %s to users', (name, table) => {
    const config = getTableConfig(table);
    const [foreignKey] = config.foreignKeys;

    expect(config.name).toBe(name);
    expect(foreignKey?.reference().foreignTable).toBe(users);
    expect(foreignKey?.onDelete).toBe('cascade');
    expect(config.enableRLS).toBe(true);
  });

  it('protects verification records with row-level security', () => {
    const config = getTableConfig(verifications);

    expect(config.name).toBe('verifications');
    expect(config.enableRLS).toBe(true);
  });
});
