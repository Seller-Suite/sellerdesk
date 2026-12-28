import type { Database } from '@repo/database';

export type RecordedCall = { method: string; args: unknown[] };

type FakeDatabase = {
  select: () => object;
  selectDistinct: () => object;
  insert: (table: unknown) => object;
  execute: (query: unknown) => object;
  update: (table: unknown) => object;
  delete: (table: unknown) => object;
  transaction: <T>(run: (tx: FakeDatabase) => Promise<T>) => Promise<T>;
};

/**
 * A stand-in for the Drizzle client for database-free tests. Every query builder step is recorded and
 * returns the same builder; awaiting a query resolves to the next queued result. SQL itself is checked
 * by the real-Postgres tests in __tests__/db, so these tests cover the mapping and branching around it.
 * A queued Error rejects the query instead of resolving it.
 */
export function createFakeDatabase(results: unknown[]) {
  const queue = [...results];
  const calls: RecordedCall[] = [];

  /** Creates one query builder that resolves to the next queued result when awaited. */
  function createQuery(): object {
    const query: object = new Proxy(
      {},
      {
        get(_target, property) {
          if (property === 'then') {
            return (resolve: (value: unknown) => void, reject: (error: unknown) => void) => {
              const next = queue.shift();
              if (next instanceof Error) reject(next);
              else resolve(next);
            };
          }
          return (...args: unknown[]) => {
            calls.push({ method: String(property), args });
            return query;
          };
        },
      }
    );
    return query;
  }

  // Record writes and raw statements with the same result queue as reads.
  function recorded(method: string) {
    return (argument: unknown) => {
      calls.push({ method, args: [argument] });
      return createQuery();
    };
  }

  const fake: FakeDatabase = {
    update: recorded('update'),
    delete: recorded('delete'),
    execute: recorded('execute'),
    select: () => createQuery(),
    selectDistinct: () => createQuery(),
    insert: (table: unknown) => {
      calls.push({ method: 'insert', args: [table] });
      return createQuery();
    },
    transaction: async (run) => run(fake),
  };

  return { db: fake as unknown as Database, calls };
}

/** Returns the arguments of every recorded call with the given method name. */
export function argsOf(calls: RecordedCall[], method: string) {
  return calls.filter((call) => call.method === method).map((call) => call.args);
}
