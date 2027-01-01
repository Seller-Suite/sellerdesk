import { createHash } from 'node:crypto';

import {
  operationRecoveryFingerprintPreimage,
  permissionsForRole,
  WorkspaceRole,
  WorkspaceStatus,
  type OperationRecoveryKind,
} from '@repo/contracts';
import {
  operationRecoveryReceipts,
  orderPaymentEntries,
  orders,
  productCreateRequests,
  stockAdjustmentRequests,
  stockMovements,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import {
  executeRegisteredOperation,
  fenceOperation,
  prepareOperation,
  readOperationStatus,
  type RecoveryActor,
} from '../../../src/modules/operationRecovery/service';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor: RecoveryActor = {
  workspaceId: uuid(1),
  memberId: uuid(2),
  userId: uuid(3),
  permissions: permissionsForRole(WorkspaceRole.ADMIN),
};
const legacyHash = 'a'.repeat(64);
const actorDigest = createHash('sha256')
  .update(
    JSON.stringify([
      'sellerset-operation-recovery-actor-v1',
      actor.workspaceId,
      actor.memberId,
      actor.userId,
    ])
  )
  .digest('hex');
function tokenFor(kind: OperationRecoveryKind) {
  const operationId = uuid(4);
  return {
    operationId,
    fingerprint: createHash('sha256')
      .update(operationRecoveryFingerprintPreimage(kind, operationId, legacyHash))
      .digest('hex'),
  };
}
const token = tokenFor('product_create');
const row = {
  workspaceId: actor.workspaceId,
  memberId: actor.memberId,
  actorHash: actorDigest,
  ...token,
  kind: 'product_create',
  status: 'pending',
};
const publicRow = {
  workspaceId: actor.workspaceId,
  memberId: actor.memberId,
  ...token,
  kind: 'product_create',
  status: 'pending',
};
const unknown = { ...token, status: 'unknown' };
type Op = 'select' | 'insert' | 'update';
type Step = { op: Op; rows: unknown[] };
const select = (rows: unknown[] = []): Step => ({ op: 'select', rows });
const insert = (rows: unknown[] = []): Step => ({ op: 'insert', rows });
const update = (rows: unknown[] = []): Step => ({ op: 'update', rows });
const authority = [
  select([{ status: WorkspaceStatus.ACTIVE }]),
  select([{ role: WorkspaceRole.ADMIN }]),
];
const noLegacy = [select(), select(), select(), select()];

/** Real Drizzle expressions with scripted response rows; actual locks/concurrency covered by the PG suite. */
function harness(steps: Step[], acquired = true) {
  const pending = [...steps];
  const order: string[] = [];
  const calls: {
    op: Op;
    table?: unknown;
    join?: unknown;
    where?: SQL;
    values?: unknown;
    locks: unknown[][];
  }[] = [];
  function execute(op: Op, table?: unknown) {
    order.push(op);
    const next = pending.shift();
    if (!next || next.op !== op) throw new Error(`Unexpected ${op}`);
    const call: (typeof calls)[number] = { op, table, locks: [] };
    calls.push(call);
    const query: Promise<unknown[]> = Object.assign(Promise.resolve(next.rows), {
      from: jest.fn((value: unknown) => {
        call.table = value;
        return query;
      }),
      innerJoin: jest.fn((value: unknown) => {
        call.join = value;
        return query;
      }),
      where: jest.fn((value: SQL) => {
        call.where = value;
        return query;
      }),
      values: jest.fn((value: unknown) => {
        call.values = value;
        return query;
      }),
      set: jest.fn((value: unknown) => {
        call.values = value;
        return query;
      }),
      for: jest.fn((...args: unknown[]) => {
        call.locks.push(args);
        return query;
      }),
      onConflictDoNothing: jest.fn(() => query),
      returning: jest.fn(() => query),
    });
    return query;
  }
  const tx = {
    execute: jest.fn(async (_sql: SQL) => {
      order.push('admission');
      return [{ acquired, isolation: 'read committed' }];
    }),
    select: jest.fn(() => execute('select')),
    insert: jest.fn((table: unknown) => execute('insert', table)),
    update: jest.fn((table: unknown) => execute('update', table)),
  };
  const transaction = jest.fn(async (work: (executor: typeof tx) => Promise<unknown>) => work(tx));
  return {
    db: { transaction } as unknown as Database,
    tx,
    calls,
    order,
    transaction,
    consumed: () => expect(pending).toEqual([]),
  };
}
function params(predicate?: SQL) {
  if (!predicate) throw new Error('Missing scoped query');
  return new PgDialect().sqlToQuery(predicate).params;
}

describe('operation recovery service admission and exact receipt states', () => {
  it.each([
    { side: { ...actor, userId: 'invalid' }, steps: [] },
    { side: actor, steps: [select()] },
    { side: actor, steps: [select([{ status: WorkspaceStatus.DELETING }])] },
    { side: actor, steps: [authority[0]!, select()] },
    { side: actor, steps: [authority[0]!, select([{ role: 'invalid' }])] },
    { side: { ...actor, permissions: [] }, steps: authority },
    { side: actor, steps: [authority[0]!, select([{ role: WorkspaceRole.AGENT }])] },
  ])(
    'rejects invalid or insufficient current actor without receipt writes',
    async ({ side, steps }) => {
      const h = harness(steps);
      await expect(prepareOperation(h.db, side, 'product_create', token)).rejects.toMatchObject({
        kind: 'forbidden',
      });
      expect(h.tx.insert).not.toHaveBeenCalled();
      h.consumed();
    }
  );

  it('locks exact workspace then live member, and registers only minimal receipt metadata', async () => {
    const h = harness([...authority, select(), ...noLegacy, insert([row])]);
    expect(await prepareOperation(h.db, actor, 'product_create', token)).toEqual(publicRow);
    expect(h.calls.map((c) => c.table)).toEqual([
      workspaces,
      workspaceMembers,
      operationRecoveryReceipts,
      orders,
      productCreateRequests,
      stockAdjustmentRequests,
      orderPaymentEntries,
      operationRecoveryReceipts,
    ]);
    expect(h.order.slice(0, 3)).toEqual(['admission', 'select', 'select']);
    expect(h.calls[0]?.locks).toEqual([['share']]);
    expect(h.calls[1]?.locks).toEqual([['share']]);
    expect(params(h.calls[1]?.where)).toEqual([actor.workspaceId, actor.memberId, actor.userId]);
    expect(params(h.calls[2]?.where)).toEqual([
      actor.workspaceId,
      actor.memberId,
      actorDigest,
      token.operationId,
      token.fingerprint,
    ]);
    expect(h.calls[7]?.values).toEqual(row);
    h.consumed();
  });

  it('returns same exact registration or generic unknown for wrong kind or partial unique conflict', async () => {
    const h = harness([...authority, select([row])]);
    expect(await prepareOperation(h.db, actor, 'product_create', token)).toEqual(publicRow);
    h.consumed();
    const wrong = harness([...authority, select([{ ...row, kind: 'stock_adjustment' }])]);
    expect(await prepareOperation(wrong.db, actor, 'product_create', token)).toEqual(unknown);
    wrong.consumed();
    for (const concurrent of [[], [row], [{ ...row, kind: 'stock_adjustment' }]]) {
      const next = harness([...authority, select(), ...noLegacy, insert(), select(concurrent)]);
      expect(await prepareOperation(next.db, actor, 'product_create', token)).toEqual(
        concurrent[0]?.kind === 'product_create' ? publicRow : unknown
      );
      next.consumed();
    }
  });

  it.each([0, 1, 2, 3])(
    'never claims a pre-existing legacy key (table index %i)',
    async (index) => {
      const h = harness([
        ...authority,
        select(),
        ...noLegacy.slice(0, index),
        select([{ id: uuid(9) }]),
      ]);
      expect(await prepareOperation(h.db, actor, 'product_create', token)).toEqual(unknown);
      expect(h.tx.insert).not.toHaveBeenCalled();
      h.consumed();
    }
  );

  it('status is passive and returns no scope for absence, while fence never infers absent as safe', async () => {
    const h = harness([...authority, select()]);
    expect(await readOperationStatus(h.db, actor, token)).toEqual(unknown);
    expect(h.calls[2]?.locks).toEqual([]);
    expect(h.tx.execute).not.toHaveBeenCalled();
    expect(h.tx.update).not.toHaveBeenCalled();
    const absent = harness([...authority, select()]);
    expect(await fenceOperation(absent.db, actor, token)).toEqual(unknown);
    expect(absent.calls[2]?.locks).toEqual([['update', { skipLocked: true }]]);
    expect(absent.tx.update).not.toHaveBeenCalled();
    h.consumed();
    absent.consumed();
  });

  it('returns unknown on a contended common key before reading receipt, but still checks actor', async () => {
    const waiting = harness(authority, false);
    expect(await fenceOperation(waiting.db, actor, token)).toEqual(unknown);
    expect(waiting.order).toEqual(['admission', 'select', 'select']);
    expect(waiting.tx.update).not.toHaveBeenCalled();
    waiting.consumed();
    const denied = harness([select()], false);
    await expect(fenceOperation(denied.db, actor, token)).rejects.toMatchObject({
      kind: 'forbidden',
    });
    denied.consumed();
  });

  it('returns known status only for current permitted actor and leaves receipt unchanged', async () => {
    const current = harness([...authority, select([row])]);
    expect(await readOperationStatus(current.db, actor, token)).toEqual(publicRow);
    expect(current.tx.update).not.toHaveBeenCalled();
    current.consumed();
    const demoted = harness([
      authority[0]!,
      select([{ role: WorkspaceRole.AGENT }]),
      select([row]),
    ]);
    await expect(readOperationStatus(demoted.db, actor, token)).rejects.toMatchObject({
      kind: 'forbidden',
    });
    demoted.consumed();
  });
  it.each(['committed', 'definitive_not_committed'] as const)(
    'returns terminal %s without changing receipt',
    async (status) => {
      const terminal = { ...row, status };
      const h = harness([...authority, select([terminal])]);
      expect(await fenceOperation(h.db, actor, token)).toEqual({ ...publicRow, status });
      expect(h.tx.update).not.toHaveBeenCalled();
      h.consumed();
    }
  );

  it('fences only an exact pending row and never an untracked legacy key', async () => {
    const h = harness([
      ...authority,
      select([row]),
      ...noLegacy,
      update([{ ...row, status: 'definitive_not_committed' }]),
    ]);
    expect(await fenceOperation(h.db, actor, token)).toEqual({
      ...publicRow,
      status: 'definitive_not_committed',
    });
    expect(h.calls.at(-1)?.values).toEqual({ status: 'definitive_not_committed' });
    expect(params(h.calls.at(-1)?.where)).toEqual([
      actor.workspaceId,
      actor.memberId,
      actorDigest,
      token.operationId,
      token.fingerprint,
      'pending',
    ]);
    h.consumed();
    const lost = harness([...authority, select([row]), ...noLegacy, update()]);
    await expect(fenceOperation(lost.db, actor, token)).rejects.toMatchObject({
      kind: 'unavailable',
    });
    lost.consumed();
    const legacy = harness([...authority, select([row]), select([{ id: uuid(9) }])]);
    expect(await fenceOperation(legacy.db, actor, token)).toEqual(unknown);
    expect(legacy.tx.update).not.toHaveBeenCalled();
    legacy.consumed();
  });

  it('blocks a mismatching digest, absent/terminal registration and a pre-existing receipt before writer', async () => {
    const writer = jest.fn(async () => 'TEST-ONLY');
    const wrong = harness([]);
    await expect(
      executeRegisteredOperation(wrong.db, actor, 'product_create', token, 'b'.repeat(64), writer)
    ).rejects.toMatchObject({ kind: 'invalid' });
    expect(wrong.transaction).not.toHaveBeenCalled();
    for (const rows of [
      [],
      [{ ...row, status: 'committed' }],
      [{ ...row, kind: 'stock_adjustment' }],
    ]) {
      const h = harness([...authority, select(rows)]);
      await expect(
        executeRegisteredOperation(h.db, actor, 'product_create', token, legacyHash, writer)
      ).rejects.toMatchObject({ kind: 'unavailable' });
      h.consumed();
    }
    const old = harness([...authority, select([row]), select([{ id: uuid(9) }])]);
    await expect(
      executeRegisteredOperation(old.db, actor, 'product_create', token, legacyHash, writer)
    ).rejects.toMatchObject({ kind: 'unavailable' });
    expect(writer).not.toHaveBeenCalled();
    old.consumed();
  });

  it.each([
    ['manual_order_create', orders],
    ['product_create', productCreateRequests],
    ['stock_adjustment', stockAdjustmentRequests],
    ['payment_record', orderPaymentEntries],
    ['refund_record', orderPaymentEntries],
  ] as const)(
    'commits %s only after actual exact legacy query succeeds in the same transaction',
    async (kind, table) => {
      const exact = tokenFor(kind);
      const registered = { ...row, ...exact, kind };
      const h = harness([
        ...authority,
        select([registered]),
        ...noLegacy,
        select([{ id: uuid(9) }]),
        update([{ status: 'committed' }]),
      ]);
      const writer = jest.fn(async () => 'TEST-ONLY');
      expect(await executeRegisteredOperation(h.db, actor, kind, exact, legacyHash, writer)).toBe(
        'TEST-ONLY'
      );
      expect(writer).toHaveBeenCalledWith(h.tx, exact.operationId);
      expect(h.calls[7]?.table).toBe(table);
      expect(h.calls.at(-1)?.values).toEqual({ status: 'committed' });
      const values = params(h.calls[7]?.where);
      expect(values).toContain(actor.workspaceId);
      expect(values).toContain(exact.operationId);
      expect(values).toContain(legacyHash);
      if (kind !== 'product_create') expect(values).toContain(actor.memberId);
      if (kind === 'stock_adjustment') expect(h.calls[7]?.join).toBe(stockMovements);
      if (kind === 'payment_record' || kind === 'refund_record')
        expect(values).toContain(kind === 'payment_record' ? 'payment' : 'refund');
      h.consumed();
    }
  );

  it('does not mark a successful callback committed without corresponding legacy row or successful terminal CAS', async () => {
    const writer = jest.fn(async () => undefined);
    const noReceipt = harness([...authority, select([row]), ...noLegacy, select()]);
    await expect(
      executeRegisteredOperation(noReceipt.db, actor, 'product_create', token, legacyHash, writer)
    ).rejects.toMatchObject({ kind: 'unavailable' });
    expect(noReceipt.tx.update).not.toHaveBeenCalled();
    noReceipt.consumed();
    const noTerminal = harness([
      ...authority,
      select([row]),
      ...noLegacy,
      select([{ id: uuid(9) }]),
      update(),
    ]);
    await expect(
      executeRegisteredOperation(noTerminal.db, actor, 'product_create', token, legacyHash, writer)
    ).rejects.toMatchObject({ kind: 'unavailable' });
    noTerminal.consumed();
  });
});
