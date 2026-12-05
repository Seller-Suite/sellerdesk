import { PgDialect, getTableConfig } from 'drizzle-orm/pg-core';

import { auditEvents, users, workspaceMembers, workspaces } from '../src/schema';
import { inList } from '../src/schema/utils';

/** Renders a check constraint to SQL text so its content can be asserted. */
function renderCheck(table: Parameters<typeof getTableConfig>[0], name: string) {
  const check = getTableConfig(table).checks.find((candidate) => candidate.name === name);
  if (!check) throw new Error(`missing check ${name}`);
  return new PgDialect().sqlToQuery(check.value).sql;
}

describe('inList', () => {
  it('renders a quoted column and quoted values', () => {
    expect(new PgDialect().sqlToQuery(inList('role', ['a', 'b'])).sql).toBe(`"role" in ('a', 'b')`);
  });
});

describe('workspaces schema', () => {
  const config = getTableConfig(workspaces);

  it('has the documented columns, defaults and row-level security', () => {
    expect(config.name).toBe('workspaces');
    expect(config.columns.map((column) => column.name)).toEqual([
      'id',
      'name',
      'status',
      'timezone',
      'created_at',
      'updated_at',
    ]);
    expect(workspaces.status.default).toBe('active');
    expect(workspaces.timezone.default).toBe('Asia/Kolkata');
    expect(workspaces.name.notNull).toBe(true);
    expect(config.enableRLS).toBe(true);
  });

  it('limits the name length and the status values', () => {
    expect(renderCheck(workspaces, 'workspaces_name_length')).toContain('between 1 and 120');
    expect(renderCheck(workspaces, 'workspaces_status_valid')).toBe(
      `"status" in ('active', 'deleting')`
    );
  });
});

describe('workspace members schema', () => {
  const config = getTableConfig(workspaceMembers);

  it('has the documented columns and row-level security', () => {
    expect(config.name).toBe('workspace_members');
    expect(config.columns.map((column) => column.name)).toEqual([
      'id',
      'workspace_id',
      'user_id',
      'role',
      'display_name',
      'joined_at',
      'removed_at',
      'created_at',
      'updated_at',
    ]);
    expect(workspaceMembers.workspaceId.notNull).toBe(true);
    expect(workspaceMembers.userId.notNull).toBe(false);
    expect(workspaceMembers.removedAt.notNull).toBe(false);
    expect(config.enableRLS).toBe(true);
  });

  it('references the workspace and restricts deleting a user that has memberships', () => {
    const foreignKeys = config.foreignKeys.map((foreignKey) => ({
      table: foreignKey.reference().foreignTable,
      onDelete: foreignKey.onDelete,
    }));
    expect(foreignKeys).toEqual([
      { table: workspaces, onDelete: 'no action' },
      { table: users, onDelete: 'restrict' },
    ]);
  });

  it('is a composite foreign key target and allows one active membership per user', () => {
    const [uniqueConstraint] = config.uniqueConstraints;
    expect(uniqueConstraint?.columns.map((column) => column.name)).toEqual(['workspace_id', 'id']);

    const activeIndex = config.indexes.find(
      (index) => index.config.name === 'workspace_members_active_user_unique'
    );
    expect(activeIndex?.config.unique).toBe(true);
    expect(activeIndex?.config.where).toBeDefined();
    expect(config.indexes.map((index) => index.config.name)).toContain(
      'workspace_members_user_id_idx'
    );
  });

  it('checks the role, the display name length and the user-or-removed rule', () => {
    expect(renderCheck(workspaceMembers, 'workspace_members_role_valid')).toBe(
      `"role" in ('owner', 'admin', 'moderator', 'agent')`
    );
    expect(renderCheck(workspaceMembers, 'workspace_members_display_name_length')).toContain(
      'between 1 and 120'
    );
    expect(renderCheck(workspaceMembers, 'workspace_members_user_or_removed')).toContain(
      'is not null or'
    );
  });
});

describe('audit events schema', () => {
  const config = getTableConfig(auditEvents);

  it('has no foreign keys so audit rows outlive workspaces, users and members', () => {
    expect(config.foreignKeys).toHaveLength(0);
    expect(auditEvents.workspaceId.notNull).toBe(false);
    expect(auditEvents.actorUserId.notNull).toBe(false);
    expect(auditEvents.actorMemberId.notNull).toBe(false);
    expect(config.enableRLS).toBe(true);
  });

  it('has the documented columns and an index on workspace and time', () => {
    expect(config.columns.map((column) => column.name)).toEqual([
      'id',
      'workspace_id',
      'actor_user_id',
      'actor_member_id',
      'action',
      'target_type',
      'target_id',
      'metadata',
      'occurred_at',
    ]);
    expect(config.indexes.map((index) => index.config.name)).toEqual([
      'audit_events_workspace_occurred_idx',
    ]);
  });

  it('only accepts the documented actions', () => {
    const rendered = renderCheck(auditEvents, 'audit_events_action_valid');
    expect(rendered).toContain(`'workspace.created'`);
    expect(rendered).toContain(`'billing.override_removed'`);
    expect(rendered.match(/'/g)).toHaveLength(40);
  });

  it('requires a workspace unless the action is an account-wide billing action', () => {
    const rendered = renderCheck(auditEvents, 'audit_events_workspace_scoped');
    expect(rendered).toContain('is not null or');
    expect(rendered).toContain(`'billing.%'`);
  });
});
