import { users, type Database } from '@repo/database';
import { desc } from 'drizzle-orm';

import type { AuthSessionReader } from '../types';
import { createSessionUserReader } from '../utils';
import type { AdminUsersDependencies } from './types';

/** Connects the admin routes to live session checks and the paginated user query. */
export function createAdminUsersDependencies(
  db: Database,
  getSession: AuthSessionReader
): AdminUsersDependencies {
  return {
    getSessionUser: createSessionUserReader(getSession, { requireVerifiedEmail: true }),

    /** Returns only the fields needed by the admin user list. */
    async listUsers({ limit, offset }) {
      const rows = await db
        .select({
          id: users.id,
          name: users.name,
          email: users.email,
          emailVerified: users.emailVerified,
          role: users.role,
          createdAt: users.createdAt,
        })
        .from(users)
        .orderBy(desc(users.createdAt), desc(users.id))
        .limit(limit)
        .offset(offset);

      return rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }));
    },
  };
}
