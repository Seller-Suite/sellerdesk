import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';

import * as schema from './schema';

export function createDatabase(url: string) {
  const sql = postgres(url, { max: 10, prepare: false });
  const db = drizzle(sql, { schema });

  return { db, close: () => sql.end() };
}

export type Database = ReturnType<typeof createDatabase>['db'];
