import type { Database } from '@repo/database';
import { sql } from 'drizzle-orm';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/** Resolves once at least `count` sessions of this database are blocked waiting for a row or transaction lock. */
export async function waitForBlockedSessions(db: Database, count: number) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const rows = await db.execute<{ blocked: number }>(
      sql`select count(*)::int as blocked from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`
    );
    if (rows[0]!.blocked >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Fewer than ${count} sessions became blocked on a lock.`);
}

/** Runs `work` in a transaction that stays open until `release` is called; `ready` resolves once `work` is done. */
export function holdTransaction(db: Database, work: (tx: Tx) => Promise<void>) {
  let release!: () => void;
  let signalReady!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const ready = new Promise<void>((resolve) => (signalReady = resolve));
  const finished = db.transaction(async (tx) => {
    await work(tx);
    signalReady();
    await gate;
  });
  return { ready, release, finished };
}
