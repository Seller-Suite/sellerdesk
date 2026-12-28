import { getTableConfig } from 'drizzle-orm/pg-core';
import * as schema from '../src/schema/orders';
import { users } from '../src/schema/auth';
import { workspaceMembers, workspaces } from '../src/schema/workspaces';

const tables = Object.values(schema);

describe('order tables tenant isolation', () => {
  for (const table of tables) {
    const config = getTableConfig(table);
    it(config.name + ' denies direct client access and scopes parent references', () => {
      expect(config.enableRLS).toBe(true);
      expect(config.policies).toHaveLength(0);
      expect(table.workspaceId.notNull).toBe(true);
      expect(config.foreignKeys.some((key) => key.reference().foreignTable === workspaces)).toBe(
        true
      );
      for (const key of config.foreignKeys) {
        const ref = key.reference();
        if (ref.foreignTable === workspaces || ref.foreignTable === users) continue;
        expect(ref.columns[0]?.name).toBe('workspace_id');
        expect(ref.foreignColumns[0]?.name).toBe('workspace_id');
      }
    });
  }

  it('covers every order table', () => {
    expect(tables.map((table) => getTableConfig(table).name).sort()).toEqual([
      'order_counters',
      'order_items',
      'order_payment_entries',
      'orders',
      'product_create_requests',
      'product_variants',
      'products',
      'stock_adjustment_requests',
      'stock_movements',
    ]);
  });

  it('never references users: the acting party is a workspace member that outlives the account', () => {
    for (const table of tables) {
      for (const key of getTableConfig(table).foreignKeys) {
        expect(key.reference().foreignTable).not.toBe(users);
      }
    }
    for (const [table, column] of [
      [schema.orders, 'created_by_member_id'],
      [schema.orderPaymentEntries, 'recorded_by_member_id'],
    ] as const) {
      const actorKeys = getTableConfig(table).foreignKeys.filter((key) =>
        key.reference().columns.some((c) => c.name === column)
      );
      expect(actorKeys).toHaveLength(1);
      const ref = actorKeys[0]!.reference();
      expect(ref.foreignTable).toBe(workspaceMembers);
      expect(ref.columns.map((c) => c.name)).toEqual(['workspace_id', column]);
    }
  });
});
