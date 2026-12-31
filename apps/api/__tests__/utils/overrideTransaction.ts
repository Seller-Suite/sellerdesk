import type { Database } from '@repo/database';

/** Returns a database that behaves exactly like `db` except that its transaction method is the one given, so a test can observe or extend each transaction. */
export function overrideTransaction(db: Database, transaction: Database['transaction']): Database {
  return Object.create(db, { transaction: { value: transaction } });
}
