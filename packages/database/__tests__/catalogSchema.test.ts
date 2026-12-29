import { getTableConfig } from 'drizzle-orm/pg-core';

import * as schema from '../src/schema/catalog';
import { workspaces } from '../src/schema/workspaces';

describe('catalog enrichment tenant schema', () => {
  for (const table of Object.values(schema)) {
    const config = getTableConfig(table);
    it(config.name + ' enables RLS and uses tenant-scoped parent references', () => {
      expect(config.enableRLS).toBe(true);
      expect(config.policies).toHaveLength(0);
      expect(table.workspaceId.notNull).toBe(true);
      expect(config.foreignKeys.some((key) => key.reference().foreignTable === workspaces)).toBe(
        true
      );
      for (const key of config.foreignKeys) {
        const ref = key.reference();
        if (ref.foreignTable === workspaces) continue;
        expect(ref.columns[0]?.name).toBe('workspace_id');
        expect(ref.foreignColumns[0]?.name).toBe('workspace_id');
      }
    });
  }
});
