import { users, type Database } from '@repo/database';
import { desc } from 'drizzle-orm';

import type { UserRepository } from './types';

export function createUserRepository(db: Database): UserRepository {
  return {
    async create(input) {
      const [row] = await db
        .insert(users)
        .values(input)
        .onConflictDoNothing({ target: users.email })
        .returning();

      return row ?? null;
    },

    async list(limit) {
      return db.select().from(users).orderBy(desc(users.createdAt)).limit(limit);
    },
  };
}
