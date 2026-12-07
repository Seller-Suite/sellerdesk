import type { BillingCurrency, LimitEntitlementKey } from '@repo/contracts';

import type { PlanLimitNoun } from './types';

/** Status labels on a plan card: the plan the account gets, or a plan that cannot be bought yet. */
export const PLAN_STATUS_LABELS = {
  yourPlan: 'Your plan',
  comingSoon: 'Coming soon',
} as const;

/** Price wording: the zero price, the per-month suffix and the note on a price not yet confirmed. */
export const PLAN_PRICE_COPY = {
  free: 'Free',
  perMonth: '/month',
  proposed: 'Proposed price',
} as const;

/** The locale each billing currency is formatted in, so INR uses Indian digit grouping and USD uses US formatting. */
export const PLAN_PRICE_LOCALES: Record<BillingCurrency, string> = {
  INR: 'en-IN',
  USD: 'en-US',
};

/** The line on the plan step that names the currency the account is billed in. */
export const PLAN_BILLED_IN_COPY: Record<BillingCurrency, string> = {
  INR: 'Billed in INR',
  USD: 'Billed in USD',
};

/**
 * The noun each limit is described with on a plan card. Every limit key has an entry, so a new key must be decided
 * here; null means the card does not describe that limit yet, and only a noun is ever shown.
 */
export const PLAN_LIMIT_NOUNS: Record<LimitEntitlementKey, PlanLimitNoun | null> = {
  'workspaces.max': { singular: 'workspace', plural: 'workspaces' },
  'members.max': null,
  'channels.max': null,
  'quickReplies.max': null,
  'products.max': null,
  'orders.max': null,
};
