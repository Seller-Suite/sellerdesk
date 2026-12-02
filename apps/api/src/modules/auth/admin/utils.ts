import { users, type Database } from '@repo/database';
import { desc } from 'drizzle-orm';

import type { AuthSessionReader } from '../types';
import type { AdminUsersDependencies } from './types';

/** Connects the admin routes to live session checks and the paginated user query. */
export function createAdminUsersDependencies(
  db: Database,
  getSession: AuthSessionReader
): AdminUsersDependencies {
  return {
    /** Reads the current role from an email-verified session without refreshing it. */
    async getSessionUser(headers) {
      const session = await getSession({
        headers,
        query: { disableCookieCache: true, disableRefresh: true },
      });
      return session?.user.emailVerified ? session.user : null;
    },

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
