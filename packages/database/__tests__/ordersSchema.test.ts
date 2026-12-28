import { getTableConfig } from 'drizzle-orm/pg-core';
import * as schema from '../src/schema/orders';
import { users } from '../src/schema/auth';
import { workspaces } from '../src/schema/workspaces';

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
      'product_variants',
      'products',
      'stock_movements',
    ]);
  });

  it('only references users for the acting user, never as a tenant link', () => {
    for (const table of tables) {
      for (const key of getTableConfig(table).foreignKeys) {
        const ref = key.reference();
        if (ref.foreignTable !== users) continue;
        expect(ref.columns.map((column) => column.name)).toEqual(
          expect.arrayContaining([expect.stringMatching(/_by_user_id$/)])
        );
      }
    }
  });
});
