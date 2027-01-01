import { PgDialect, getTableConfig } from 'drizzle-orm/pg-core';

import { operationRecoveryReceipts, workspaceMembers, workspaces } from '../src/schema';

describe('operation recovery receipt schema', () => {
  const config = getTableConfig(operationRecoveryReceipts);
  const names = (columns: { name: string }[]) => columns.map((column) => column.name);

  it('holds only minimal non-null actor-bound receipt fields with RLS and an exact tenant-scoped key', () => {
    expect(config.name).toBe('operation_recovery_receipts');
    expect(config.enableRLS).toBe(true);
    expect(config.policies).toEqual([]);
    expect(names(config.columns)).toEqual([
      'workspace_id',
      'operation_id',
      'member_id',
      'actor_hash',
      'fingerprint',
      'kind',
      'status',
    ]);
    expect(config.columns.every((column) => column.notNull && !column.hasDefault)).toBe(true);
    expect(config.primaryKeys.map((key) => names(key.columns))).toEqual([
      ['workspace_id', 'operation_id'],
    ]);
  });

  it('resolves both restrictive tenant foreign-key callbacks with exact member ownership', () => {
    const foreignKeys = config.foreignKeys.map((key) => ({
      target: key.reference().foreignTable,
      columns: names(key.reference().columns),
      foreignColumns: names(key.reference().foreignColumns),
      onDelete: key.onDelete,
    }));
    expect(foreignKeys).toEqual([
      {
        target: workspaces,
        columns: ['workspace_id'],
        foreignColumns: ['id'],
        onDelete: 'no action',
      },
      {
        target: workspaceMembers,
        columns: ['workspace_id', 'member_id'],
        foreignColumns: ['workspace_id', 'id'],
        onDelete: 'no action',
      },
    ]);
  });

  it('enforces one pending receipt per actor and kind without treating terminal receipts as pending', () => {
    const [index] = config.indexes;
    expect(config.indexes).toHaveLength(1);
    expect(index?.config.name).toBe('operation_recovery_receipts_pending_scope_idx');
    expect(index?.config.unique).toBe(true);
    expect(index?.config.columns.map((column) => ('name' in column ? column.name : null))).toEqual([
      'workspace_id',
      'member_id',
      'actor_hash',
      'kind',
    ]);
    expect(new PgDialect().sqlToQuery(index!.config.where!).sql).toBe("status = 'pending'");
  });
});
