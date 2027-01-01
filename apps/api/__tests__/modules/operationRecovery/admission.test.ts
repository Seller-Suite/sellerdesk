import { operationRecoveryReceipts, type Database } from '@repo/database';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import {
  assertLegacyOperationKeyAvailable,
  lockOperationKey,
  recoveryOperationKey,
} from '../../../src/modules/operationRecovery/admission';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
const workspaceId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const operationId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const dialect = new PgDialect();

function harness(options: { registered?: boolean; acquired?: boolean; isolation?: string } = {}) {
  const calls: string[] = [];
  const where = jest.fn(async (_sql: SQL) => {
    calls.push('where');
    return options.registered ? [{ operationId }] : [];
  });
  const from = jest.fn((_table: unknown) => ({ where }));
  const select = jest.fn((_fields: unknown) => {
    calls.push('select');
    return { from };
  });
  const execute = jest.fn(async (_sql: SQL) => {
    calls.push('lock');
    return [
      { acquired: options.acquired ?? true, isolation: options.isolation ?? 'read committed' },
    ];
  });
  return { tx: { execute, select } as unknown as Tx, calls, execute, select, where, from };
}
function input(
  mode: 'disabled' | 'recovery-aware' = 'recovery-aware',
  idempotencyKey = operationId
) {
  return { mode, workspaceId, idempotencyKey };
}

describe('operation-key transaction admission', () => {
  it('leaves explicitly disabled and non-recovery legacy keys untouched', async () => {
    const h = harness({ registered: true });
    await assertLegacyOperationKeyAvailable(h.tx, input('disabled'));
    await assertLegacyOperationKeyAvailable(h.tx, input('recovery-aware', 'old-key-1'));
    expect(h.calls).toEqual([]);
    expect(recoveryOperationKey('legacy')).toBeUndefined();
    expect(recoveryOperationKey(operationId.toUpperCase())).toBe(operationId);
    await expect(
      assertLegacyOperationKeyAvailable(h.tx, { ...input(), mode: 'unknown' as never })
    ).rejects.toMatchObject({ kind: 'invalid_scope' });
  });

  it('checks the registry only after the common lock, and refuses any registered key', async () => {
    const h = harness({ registered: true });
    await expect(
      assertLegacyOperationKeyAvailable(h.tx, input('recovery-aware', operationId.toUpperCase()))
    ).rejects.toMatchObject({ kind: 'registered_key' });
    expect(h.calls).toEqual(['lock', 'select', 'where']);
    expect(h.from).toHaveBeenCalledWith(operationRecoveryReceipts);
    expect(dialect.sqlToQuery(h.where.mock.calls[0]![0]).params).toEqual([
      workspaceId,
      operationId,
    ]);
  });

  it('allows an unregistered candidate through admission only, without inserting proof', async () => {
    const h = harness();
    await assertLegacyOperationKeyAvailable(h.tx, input());
    expect(h.calls).toEqual(['lock', 'select', 'where']);
  });

  it('uses one two-integer advisory key for blocking and try, lower-case workspace and exact UUID', async () => {
    const h = harness();
    await lockOperationKey(h.tx, workspaceId, operationId, 'wait');
    await lockOperationKey(h.tx, workspaceId.toUpperCase(), operationId, 'try');
    await lockOperationKey(h.tx, operationId, operationId, 'wait');
    const [first, second, other] = h.execute.mock.calls.map(([q]) => dialect.sqlToQuery(q));
    expect(first!.sql).toContain('pg_advisory_xact_lock($1::integer, $2::integer)');
    expect(second!.sql).toContain('pg_try_advisory_xact_lock($1::integer, $2::integer)');
    // Golden vectors preserve the exact original SHA-256/int32BE lock namespace.
    expect(first!.params).toEqual([-599345836, -1846706585]);
    expect(first!.params).toEqual(second!.params);
    expect(other!.params).toEqual([-671573266, 1340119834]);
    expect(first!.params).not.toEqual(other!.params);
    expect(first!.params.every((p) => Number.isInteger(p))).toBe(true);
    expect(dialect.sqlToQuery(h.execute.mock.calls[0]![0]).sql).toContain(
      "current_setting('transaction_isolation')"
    );
  });

  it('returns false on try-lock contention and rejects non-canonical or invalid lock inputs', async () => {
    const h = harness({ acquired: false });
    expect(await lockOperationKey(h.tx, workspaceId, operationId, 'try')).toBe(false);
    await expect(
      lockOperationKey(h.tx, workspaceId, operationId.toUpperCase(), 'wait')
    ).rejects.toMatchObject({ kind: 'invalid_scope' });
    await expect(
      lockOperationKey(h.tx, 'invalid-workspace', operationId, 'wait')
    ).rejects.toMatchObject({ kind: 'invalid_scope' });
    expect(h.execute).toHaveBeenCalledTimes(1);
  });

  it.each(['repeatable read', 'serializable'])(
    'cannot use a pre-lock %s snapshot as admission evidence',
    async (isolation) => {
      const h = harness({ isolation });
      await expect(assertLegacyOperationKeyAvailable(h.tx, input())).rejects.toMatchObject({
        kind: 'unsupported_isolation',
      });
      expect(h.calls).toEqual(['lock']);
      await expect(lockOperationKey(h.tx, workspaceId, operationId, 'try')).rejects.toMatchObject({
        kind: 'unsupported_isolation',
      });
    }
  );
});
