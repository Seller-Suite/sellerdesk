import type { Database } from '@repo/database';

/** A database client or an open transaction; billing helpers run on either, so they join a caller's transaction. */
export type DatabaseExecutor =
  | Database
  | Parameters<Parameters<Database['transaction']>[0]>[0];
