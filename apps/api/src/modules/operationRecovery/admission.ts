import { createHash } from 'node:crypto';

import { operationRecoveryIdSchema } from '@repo/contracts';
import { operationRecoveryReceipts, type Database } from '@repo/database';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import type { LegacyOperationKeyMode } from './types';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

export type { LegacyOperationKeyMode } from './types';

export class OperationKeyAdmissionError extends Error {
  constructor(readonly kind: 'invalid_scope' | 'registered_key' | 'unsupported_isolation') {
    super('Operation key is unavailable.');
    this.name = 'OperationKeyAdmissionError';
  }
}

/** Recovery ids are canonical lowercase UUIDv4. Match uppercase legacy spellings only for admission;
 * never normalize the old request key or its canonical legacy hash. */
export function recoveryOperationKey(key: string): string | undefined {
  const canonical = key.toLowerCase();
  return operationRecoveryIdSchema.safeParse(canonical).success ? canonical : undefined;
}

/** A domain-separated 64-bit lock in PostgreSQL's TWO-integer key space. This space does not
 * overlap the original per-domain bigint advisories. Scope is the workspace and operation ID,
 * not actor, kind, fingerprint, writer, or process. All cooperating paths take this lock FIRST. */
function lockParts(workspaceId: string, operationId: string): readonly [number, number] {
  const workspace = z.uuid().safeParse(workspaceId);
  if (!workspace.success || !operationRecoveryIdSchema.safeParse(operationId).success)
    throw new OperationKeyAdmissionError('invalid_scope');
  const digest = createHash('sha256')
    .update(
      JSON.stringify([
        'sellerset-operation-key-admission-v1',
        workspace.data.toLowerCase(),
        operationId,
      ])
    )
    .digest();
  return [digest.readInt32BE(0), digest.readInt32BE(4)];
}

/** Transaction-scoped lock: release is tied to commit or rollback, never a session or manual unlock.
 * No callback or external await occurs here. A false try-lock conveys only that admission is
 * unavailable, not anything about the existence of a receipt or the business mutation. */
export async function lockOperationKey(
  tx: Tx,
  workspaceId: string,
  operationId: string,
  wait: 'wait' | 'try'
): Promise<boolean> {
  const [high, low] = lockParts(workspaceId, operationId);
  if (wait === 'try') {
    const rows = await tx.execute<{ acquired: boolean; isolation: string }>(
      sql`select pg_try_advisory_xact_lock(${high}::integer, ${low}::integer) as acquired, current_setting('transaction_isolation') as isolation`
    );
    if (rows[0]?.isolation !== 'read committed')
      throw new OperationKeyAdmissionError('unsupported_isolation');
    return rows[0]?.acquired === true;
  }
  const rows = await tx.execute<{ isolation: string }>(
    sql`select pg_advisory_xact_lock(${high}::integer, ${low}::integer), current_setting('transaction_isolation') as isolation`
  );
  // Repeatable-read/serializable may keep a snapshot from before the lock wait. Do not
  // admit a lookup against that stale snapshot. All current writer transactions are read committed.
  if (rows[0]?.isolation !== 'read committed')
    throw new OperationKeyAdmissionError('unsupported_isolation');
  return true;
}

/** Legacy/direct mutation entrypoint guard. Call FIRST in the business transaction, before
 * workspace/member locks, its existing domain advisory lock, any replay lookup and all business
 * reads/writes. In recovery-aware mode the registered key (even terminal, wrong kind/actor or
 * different fingerprint) must never enter an old/replay path. No receipt is inferred or adopted.
 * The explicitly disabled mode does not inspect the registry or acquire a new lock.
 *
 * Use one admitted operation per READ COMMITTED transaction. Keep the original validated key/hash and authorization checks in the caller; this is admission
 * only, not a grant. Registered paths must call executeRegisteredOperation instead.
 * Every direct writer and old worker must adopt the aware mode before registration/fencing can
 * be activated. Callers must map this refusal to their existing unavailable/conflict contract. */
export async function assertLegacyOperationKeyAvailable(
  tx: Tx,
  input: Readonly<{ mode: LegacyOperationKeyMode; workspaceId: string; idempotencyKey: string }>
): Promise<void> {
  if (input.mode === 'disabled') return;
  if (input.mode !== 'recovery-aware') throw new OperationKeyAdmissionError('invalid_scope');
  const operationId = recoveryOperationKey(input.idempotencyKey);
  if (!operationId) return;
  await lockOperationKey(tx, input.workspaceId, operationId, 'wait');
  const [registered] = await tx
    .select({ operationId: operationRecoveryReceipts.operationId })
    .from(operationRecoveryReceipts)
    .where(
      and(
        eq(operationRecoveryReceipts.workspaceId, input.workspaceId),
        eq(operationRecoveryReceipts.operationId, operationId)
      )
    );
  if (registered) throw new OperationKeyAdmissionError('registered_key');
}
