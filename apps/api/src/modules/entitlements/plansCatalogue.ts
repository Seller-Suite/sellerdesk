/**
 * DUMMY DEVELOPMENT VALUES. Every code, name, limit, trial length and switch in this file is a
 * placeholder for local development and tests. They are not real plan numbers. Real values come
 * from Q-35b (docs/unified-inbox/06-open-questions.md) and are edited here, not in code.
 * Production `plans:sync --apply` must not run with these values (docs/unified-inbox/07 A13).
 * Validation (Zod and startup checks) is added by ENT-07 (docs/unified-inbox/07 §4a).
 */

/** One plan version. Limits are integers ≥ 0 or null (not counted); features are booleans. */
export type PlanCatalogueEntry = {
  code: string;
  name: string;
  isDefault: boolean;
  trialDays: number | null;
  retired: boolean;
  entitlements: {
    'workspaces.max': number | null;
    'members.max': number | null;
    'channels.max': number | null;
    'quickReplies.max': number | null;
    'products.max': number | null;
    'orders.max': {
      limit: number | null;
      period: 'day' | 'week' | 'month' | 'year' | 'lifetime';
      anchor: 'calendar' | 'subscription';
    };
    'inbox.enabled': boolean;
    'channel.whatsapp': boolean;
    'channel.instagram': boolean;
  };
};

/** Whole catalogue: signup switches and every plan. Omit `trialPlan` to switch signup trials off. */
export type PlanCatalogueConfig = {
  signup: { initialPlan: string; trialPlan?: string };
  plans: PlanCatalogueEntry[];
};

/** Dummy dev catalogue. Free is the only default; trial, basic and pro have trialDays. Signup uses the trial plan until plan tables exist (D-57). */
export const PLANS_CATALOGUE: PlanCatalogueConfig = {
  signup: { initialPlan: 'free', trialPlan: 'trial' },
  plans: [
    {
      code: 'free',
      name: 'Free (dev)',
      isDefault: true,
      trialDays: null,
      retired: false,
      entitlements: {
        'workspaces.max': 2,
        'members.max': 3,
        'channels.max': 2,
        'quickReplies.max': 5,
        'products.max': 20,
        'orders.max': { limit: 50, period: 'month', anchor: 'calendar' },
        'inbox.enabled': true,
        'channel.whatsapp': true,
        'channel.instagram': false,
      },
    },
    {
      code: 'trial',
      name: 'Trial (dev)',
      isDefault: false,
      trialDays: 14,
      retired: false,
      entitlements: {
        'workspaces.max': 3,
        'members.max': 10,
        'channels.max': 5,
        'quickReplies.max': 50,
        'products.max': 200,
        'orders.max': { limit: 500, period: 'month', anchor: 'calendar' },
        'inbox.enabled': true,
        'channel.whatsapp': true,
        'channel.instagram': true,
      },
    },
    {
      code: 'basic',
      name: 'Basic (dev)',
      isDefault: false,
      trialDays: 14,
      retired: false,
      entitlements: {
        'workspaces.max': 5,
        'members.max': 10,
        'channels.max': 5,
        'quickReplies.max': 50,
        'products.max': 200,
        'orders.max': { limit: 500, period: 'month', anchor: 'calendar' },
        'inbox.enabled': true,
        'channel.whatsapp': true,
        'channel.instagram': true,
      },
    },
    {
      code: 'pro',
      name: 'Pro (dev)',
      isDefault: false,
      trialDays: 14,
      retired: false,
      entitlements: {
        'workspaces.max': 20,
        'members.max': 50,
        'channels.max': 20,
        'quickReplies.max': 500,
        'products.max': 5000,
        'orders.max': { limit: 10000, period: 'month', anchor: 'calendar' },
        'inbox.enabled': true,
        'channel.whatsapp': true,
        'channel.instagram': true,
      },
    },
  ],
};
