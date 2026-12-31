import { getTableConfig } from 'drizzle-orm/pg-core';
import * as schema from '../src/schema/inbox';
import { users } from '../src/schema/auth';
import { workspaces } from '../src/schema/workspaces';

describe('inbox tenant isolation', () => {
  for (const table of Object.values(schema)) {
    if (!('workspaceId' in table)) continue;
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
        // Workspaces and users are not tenant-owned, so a reference to them cannot be workspace-scoped.
        if (ref.foreignTable === workspaces || ref.foreignTable === users) continue;
        expect(ref.columns[0]?.name).toBe('workspace_id');
        expect(ref.foreignColumns[0]?.name).toBe('workspace_id');
      }
    });
  }

  it('records the signed-in user that started a connect attempt, nullable for rows that predate it', () => {
    const column = schema.inboxConnectAttempts.actorUserId;
    expect(column.name).toBe('actor_user_id');
    expect(column.notNull).toBe(false);
    const references = getTableConfig(schema.inboxConnectAttempts).foreignKeys.map(
      (key) => key.reference().foreignTable
    );
    expect(references).toContain(users);
  });
});
