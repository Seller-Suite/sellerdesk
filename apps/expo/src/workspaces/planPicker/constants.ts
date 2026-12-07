import type { BillingCurrency } from '@repo/contracts';

import type { PlanFeatureRow } from './types';

/** Price wording: the zero price, the per-month suffix and the badge on a price not yet confirmed. */
export const PLAN_PRICE_COPY = {
  free: 'Free',
  perMonth: '/month',
  proposed: 'Proposed',
} as const;

/** The locale each billing currency is formatted in, so INR uses Indian digit grouping and USD uses US formatting. */
export const PLAN_PRICE_LOCALES: Record<BillingCurrency, string> = {
  INR: 'en-IN',
  USD: 'en-US',
};

/** The rows of the plan comparison, in display order; each plan shows its own value for the same limit. */
export const PLAN_FEATURE_ROWS: readonly PlanFeatureRow[] = [
  {
    key: 'products.max',
    icon: 'package',
    title: 'Product catalog',
    description: 'How many active products you can list',
    noun: {
      singular: 'active product',
      plural: 'active products',
      unlimited: 'Unlimited products',
    },
  },
  {
    key: 'workspaces.max',
    icon: 'layers',
    title: 'Workspaces',
    description: 'How many workspaces you can create',
    noun: { singular: 'workspace', plural: 'workspaces' },
  },
  {
    key: 'members.max',
    icon: 'users',
    title: 'Team members',
    description: 'How many members you can add',
    noun: { singular: 'member', plural: 'members' },
  },
  {
    key: 'orders.max',
    icon: 'shoppingCart',
    title: 'Order limit',
    description: 'How many orders you can manage',
    noun: { singular: 'order/month', plural: 'orders/month', unlimited: 'Unlimited orders' },
  },
];

/** Accessible name of the plan choice group. */
export const PLAN_GROUP_LABEL = 'Plans';

/** Words on the dialog that explains a plan cannot be chosen yet. */
export const PLAN_COMING_SOON_COPY = {
  title: 'Coming soon',
  action: 'Got it',
  message: (planName: string) =>
    `The ${planName} plan is coming soon. You can continue on Basic for now.`,
} as const;

/** Text on the selected-plan badge of the narrow layout. */
export const PLAN_SELECTED_LABEL = 'Selected';
