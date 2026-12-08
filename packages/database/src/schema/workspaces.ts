import {
  BUSINESS_CATEGORY_MAX_LENGTH,
  BUSINESS_DESCRIPTION_MAX_LENGTH,
  BUSINESS_TAX_ID_MAX_LENGTH,
  BUSINESS_WEBSITE_MAX_LENGTH,
  COMPANY_EMAIL_PATTERN,
  COUNTRY_CODE_PATTERN,
  CURRENCY_CODE_PATTERN,
  DEFAULT_BUSINESS_CATEGORY,
  DEFAULT_BUSINESS_COUNTRY,
  DEFAULT_BUSINESS_CURRENCY,
  WEBSITE_URL_PATTERN,
  WorkspaceRole,
  WorkspaceStatus,
} from '@repo/contracts';
import { sql } from 'drizzle-orm';
import {
  check,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { users } from './auth';
import { billingAccounts } from './billing';
import { inList, matches } from './utils';

const rowTimestamps = () => ({
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const workspaces = pgTable(
  'workspaces',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // The billing account of the creator; the plan limits that apply to this workspace come from it.
    billingAccountId: uuid('billing_account_id')
      .notNull()
      .references(() => billingAccounts.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    status: text('status').notNull().default(WorkspaceStatus.ACTIVE),
    timezone: text('timezone').notNull().default('Asia/Kolkata'),
    // Business details collected during onboarding. The business name is `name`. The defaults only
    // cover direct inserts; the create API always supplies category, country and currency.
    businessCategory: text('business_category').notNull().default(DEFAULT_BUSINESS_CATEGORY),
    country: text('country').notNull().default(DEFAULT_BUSINESS_COUNTRY),
    currency: text('currency').notNull().default(DEFAULT_BUSINESS_CURRENCY),
    description: text('description'),
    websiteUrl: text('website_url'),
    taxId: text('tax_id'),
    companyEmail: text('company_email'),
    ...rowTimestamps(),
  },
  (table) => [
    index('workspaces_billing_account_id_idx').on(table.billingAccountId),
    check('workspaces_name_length', sql`char_length(${table.name}) between 1 and 120`),
    check('workspaces_status_valid', inList('status', Object.values(WorkspaceStatus))),
    check(
      'workspaces_business_category_length',
      sql`char_length(${table.businessCategory}) between 1 and ${sql.raw(String(BUSINESS_CATEGORY_MAX_LENGTH))}`
    ),
    check('workspaces_country_format', matches('country', COUNTRY_CODE_PATTERN)),
    check('workspaces_currency_format', matches('currency', CURRENCY_CODE_PATTERN)),
    check(
      'workspaces_description_length',
      sql`char_length(${table.description}) between 1 and ${sql.raw(String(BUSINESS_DESCRIPTION_MAX_LENGTH))}`
    ),
    check(
      'workspaces_website_url_format',
      sql`char_length(${table.websiteUrl}) <= ${sql.raw(String(BUSINESS_WEBSITE_MAX_LENGTH))} and ${matches('website_url', WEBSITE_URL_PATTERN)}`
    ),
    check(
      'workspaces_tax_id_length',
      sql`char_length(${table.taxId}) between 1 and ${sql.raw(String(BUSINESS_TAX_ID_MAX_LENGTH))}`
    ),
    check(
      'workspaces_company_email_format',
      sql`char_length(${table.companyEmail}) <= 254 and ${matches('company_email', COMPANY_EMAIL_PATTERN)}`
    ),
  ]
).enableRLS();

// Remembers which workspace a caller's idempotency key created, so a retried create returns it.
export const workspaceCreationRequests = pgTable(
  'workspace_creation_requests',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    idempotencyKey: text('idempotency_key').notNull(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.idempotencyKey] }),
    check(
      'workspace_creation_requests_key_length',
      sql`char_length(${table.idempotencyKey}) between 1 and 128`
    ),
  ]
).enableRLS();

export const workspaceMembers = pgTable(
  'workspace_members',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'restrict' }),
    role: text('role').notNull(),
    displayName: text('display_name').notNull(),
    joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp('removed_at', { withTimezone: true }),
    ...rowTimestamps(),
  },
  (table) => [
    unique('workspace_members_workspace_id_id_unique').on(table.workspaceId, table.id),
    uniqueIndex('workspace_members_active_user_unique')
      .on(table.workspaceId, table.userId)
      .where(sql`${table.removedAt} is null`),
    index('workspace_members_user_id_idx').on(table.userId),
    check('workspace_members_role_valid', inList('role', Object.values(WorkspaceRole))),
    check(
      'workspace_members_display_name_length',
      sql`char_length(${table.displayName}) between 1 and 120`
    ),
    check(
      'workspace_members_user_or_removed',
      sql`${table.removedAt} is not null or ${table.userId} is not null`
    ),
  ]
).enableRLS();
