import { PgDialect, getTableConfig } from 'drizzle-orm/pg-core';

import {
  auditEvents,
  billingAccounts,
  subscriptions,
  users,
  workspaceCreationRequests,
  workspaceMembers,
  workspaces,
} from '../src/schema';
import { inList } from '../src/schema/utils';

/** Renders a check constraint to SQL text so its content can be asserted. */
function renderCheck(table: Parameters<typeof getTableConfig>[0], name: string) {
  const check = getTableConfig(table).checks.find((candidate) => candidate.name === name);
  if (!check) throw new Error(`missing check ${name}`);
  return new PgDialect().sqlToQuery(check.value).sql;
}

/** Lists each foreign key of a table as its target table and its delete action, resolving the reference callbacks. */
function foreignKeyTargets(table: Parameters<typeof getTableConfig>[0]) {
  return getTableConfig(table).foreignKeys.map((foreignKey) => ({
    table: foreignKey.reference().foreignTable,
    onDelete: foreignKey.onDelete,
  }));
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
      'billing_account_id',
      'name',
      'status',
      'timezone',
      'business_category',
      'country',
      'currency',
      'description',
      'website_url',
      'tax_id',
      'company_email',
      'created_at',
      'updated_at',
    ]);
    expect(workspaces.status.default).toBe('active');
    expect(workspaces.timezone.default).toBe('Asia/Kolkata');
    expect(workspaces.name.notNull).toBe(true);
    expect(workspaces.billingAccountId.notNull).toBe(true);
    for (const column of [workspaces.businessCategory, workspaces.country, workspaces.currency]) {
      expect(column.notNull).toBe(true);
    }
    expect(workspaces.businessCategory.default).toBe('Other');
    expect(workspaces.country.default).toBe('IN');
    expect(workspaces.currency.default).toBe('INR');
    for (const column of [
      workspaces.description,
      workspaces.websiteUrl,
      workspaces.taxId,
      workspaces.companyEmail,
    ]) {
      expect(column.notNull).toBe(false);
    }
    expect(config.enableRLS).toBe(true);
  });

  it('limits the business detail values', () => {
    expect(renderCheck(workspaces, 'workspaces_business_category_length')).toContain(
      'between 1 and 80'
    );
    expect(renderCheck(workspaces, 'workspaces_country_format')).toContain('[A-Z]{2}');
    expect(renderCheck(workspaces, 'workspaces_currency_format')).toContain('[A-Z]{3}');
    expect(renderCheck(workspaces, 'workspaces_description_length')).toContain(
      'between 1 and 1000'
    );
    expect(renderCheck(workspaces, 'workspaces_website_url_format')).toContain('2048');
    expect(renderCheck(workspaces, 'workspaces_tax_id_length')).toContain('between 1 and 50');
    expect(renderCheck(workspaces, 'workspaces_company_email_format')).toContain('254');
  });

  it('references the billing account with a restricting foreign key and indexes the column', () => {
    const foreignKeys = config.foreignKeys.map((foreignKey) => ({
      table: foreignKey.reference().foreignTable,
      onDelete: foreignKey.onDelete,
    }));
    expect(foreignKeys).toEqual([{ table: billingAccounts, onDelete: 'restrict' }]);
    expect(config.indexes.map((index) => index.config.name)).toContain(
      'workspaces_billing_account_id_idx'
    );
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

describe('billing accounts and subscriptions currency schema', () => {
  it('requires a currency on the account and a price and currency on each subscription', () => {
    expect(billingAccounts.currency.notNull).toBe(true);
    expect(subscriptions.priceMinor.notNull).toBe(true);
    expect(subscriptions.currency.notNull).toBe(true);
  });

  it('only accepts INR or USD as a currency and a non-negative price', () => {
    expect(renderCheck(billingAccounts, 'billing_accounts_currency_valid')).toBe(
      `"currency" in ('INR', 'USD')`
    );
    expect(renderCheck(subscriptions, 'subscriptions_currency_valid')).toBe(
      `"currency" in ('INR', 'USD')`
    );
    expect(renderCheck(subscriptions, 'subscriptions_price_minor_valid')).toContain('>= 0');
  });

  it('clears the owner of a billing account when the owner user is deleted', () => {
    expect(foreignKeyTargets(billingAccounts)).toEqual([{ table: users, onDelete: 'set null' }]);
  });

  it('restricts deleting a billing account that still has a subscription', () => {
    expect(foreignKeyTargets(subscriptions)).toEqual([
      { table: billingAccounts, onDelete: 'restrict' },
    ]);
  });
});

describe('workspace creation requests schema', () => {
  it('cascades a deleted user and keeps the workspace a retried key returns', () => {
    expect(foreignKeyTargets(workspaceCreationRequests)).toEqual([
      { table: users, onDelete: 'cascade' },
      { table: workspaces, onDelete: 'no action' },
    ]);
  });
});
