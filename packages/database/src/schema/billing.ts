import {
  BILLING_CURRENCIES,
  BillingAccountStatus,
  PlanCode,
  SubscriptionEndedReason,
  SubscriptionSource,
  SubscriptionStatus,
  type PlanLimits,
} from '@repo/contracts';
import { sql } from 'drizzle-orm';
import {
  check,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { users } from './auth';
import { inList } from './utils';

const rowTimestamps = () => ({
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// What a user pays SellerDesk for: one billing account per creator, billing every workspace that user creates.
export const billingAccounts = pgTable(
  'billing_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerUserId: uuid('owner_user_id').references(() => users.id, { onDelete: 'set null' }),
    status: text('status').notNull().default(BillingAccountStatus.ACTIVE),
    // The currency SellerDesk charges this account in, chosen from the first workspace and never changed after.
    currency: text('currency').notNull(),
    ...rowTimestamps(),
  },
  (table) => [
    uniqueIndex('billing_accounts_owner_user_unique')
      .on(table.ownerUserId)
      .where(sql`${table.ownerUserId} is not null`),
    check('billing_accounts_status_valid', inList('status', Object.values(BillingAccountStatus))),
    check('billing_accounts_currency_valid', inList('currency', BILLING_CURRENCIES)),
  ]
).enableRLS();

// The plan history of a billing account. Rows are never deleted: a plan change ends the current row and inserts a new one.
export const subscriptions = pgTable(
  'subscriptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    billingAccountId: uuid('billing_account_id')
      .notNull()
      .references(() => billingAccounts.id, { onDelete: 'restrict' }),
    planCode: text('plan_code').notNull(),
    status: text('status').notNull().default(SubscriptionStatus.ACTIVE),
    source: text('source').notNull(),
    providerSubscriptionId: text('provider_subscription_id'),
    // The plan's limits copied when the row is written, so a later catalogue edit never changes a customer's limits.
    limits: jsonb('limits').$type<PlanLimits>().notNull(),
    // The monthly price in minor units and its currency, copied when the row is written like the limits.
    priceMinor: integer('price_minor').notNull(),
    currency: text('currency').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    currentPeriodEnd: timestamp('current_period_end', { withTimezone: true }),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    endedReason: text('ended_reason'),
    ...rowTimestamps(),
  },
  (table) => [
    uniqueIndex('subscriptions_current_per_account_unique')
      .on(table.billingAccountId)
      .where(sql`${table.endedAt} is null`),
    uniqueIndex('subscriptions_provider_subscription_unique')
      .on(table.providerSubscriptionId)
      .where(sql`${table.providerSubscriptionId} is not null`),
    check('subscriptions_plan_code_valid', inList('plan_code', Object.values(PlanCode))),
    check('subscriptions_status_valid', inList('status', Object.values(SubscriptionStatus))),
    check('subscriptions_source_valid', inList('source', Object.values(SubscriptionSource))),
    check(
      'subscriptions_ended_reason_valid',
      sql`${table.endedReason} is null or ${inList('ended_reason', Object.values(SubscriptionEndedReason))}`
    ),
    check(
      'subscriptions_ended_reason_matches_end',
      sql`(${table.endedAt} is null) = (${table.endedReason} is null)`
    ),
    check('subscriptions_currency_valid', inList('currency', BILLING_CURRENCIES)),
    check('subscriptions_price_minor_valid', sql`${table.priceMinor} >= 0`),
    check('subscriptions_limits_is_object', sql`jsonb_typeof(${table.limits}) = 'object'`),
  ]
).enableRLS();
