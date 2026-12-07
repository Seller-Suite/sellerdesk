import { LIMIT_ENTITLEMENT_KEYS } from '@repo/contracts';

import { PLAN_FEATURE_ROWS } from '@/workspaces/planPicker/constants';
import {
  formatLimitPhrase,
  formatPlanAmount,
  formatPlanPrice,
  getPlanLimitPhrase,
} from '@/workspaces/planPicker/utils';

const WORKSPACE_NOUN = { singular: 'workspace', plural: 'workspaces' };

describe('PLAN_FEATURE_ROWS', () => {
  it('names only real limit keys, each once', () => {
    const keys = PLAN_FEATURE_ROWS.map((row) => row.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) expect(LIMIT_ENTITLEMENT_KEYS).toContain(key);
  });
});

describe('formatPlanAmount', () => {
  it('shows a zero price as free and omits the per-month suffix', () => {
    expect(formatPlanAmount(0, 'INR')).toBe('Free');
    expect(formatPlanAmount(99900, 'INR')).toBe('₹999');
    expect(formatPlanAmount(2900, 'USD')).toBe('$29');
  });
});

describe('formatPlanPrice', () => {
  it('shows a zero price as free in either billing currency', () => {
    expect(formatPlanPrice(0, 'INR')).toBe('Free');
    expect(formatPlanPrice(0, 'USD')).toBe('Free');
  });

  it('formats whole rupees from paise without decimals', () => {
    expect(formatPlanPrice(50000, 'INR')).toBe('₹500/month');
  });

  it('keeps paise when the rupee amount has them', () => {
    expect(formatPlanPrice(12345, 'INR')).toBe('₹123.45/month');
  });

  it('groups rupees the Indian way, using the en-IN locale', () => {
    expect(formatPlanPrice(249900, 'INR')).toBe('₹2,499/month');
    expect(formatPlanPrice(10000000, 'INR')).toBe('₹1,00,000/month');
  });

  it('formats whole dollars from cents without decimals', () => {
    expect(formatPlanPrice(1200, 'USD')).toBe('$12/month');
  });

  it('keeps cents when the dollar amount has them', () => {
    expect(formatPlanPrice(1250, 'USD')).toBe('$12.50/month');
  });

  it('groups dollars the US way, using the en-US locale', () => {
    expect(formatPlanPrice(290000, 'USD')).toBe('$2,900/month');
    expect(formatPlanPrice(10000000, 'USD')).toBe('$100,000/month');
  });
});

describe('formatLimitPhrase', () => {
  it('uses the singular noun for exactly one', () => {
    expect(formatLimitPhrase(1, WORKSPACE_NOUN)).toBe('1 workspace');
  });

  it('uses the plural noun for zero and for more than one', () => {
    expect(formatLimitPhrase(0, WORKSPACE_NOUN)).toBe('0 workspaces');
    expect(formatLimitPhrase(2, WORKSPACE_NOUN)).toBe('2 workspaces');
  });

  it('describes a null limit as unlimited', () => {
    expect(formatLimitPhrase(null, WORKSPACE_NOUN)).toBe('Unlimited workspaces');
  });
});

describe('formatLimitPhrase with a custom unlimited wording', () => {
  it("uses the noun's own unlimited text when it has one", () => {
    expect(
      formatLimitPhrase(null, {
        singular: 'active product',
        plural: 'active products',
        unlimited: 'Unlimited products',
      })
    ).toBe('Unlimited products');
  });
});

describe('getPlanLimitPhrase', () => {
  it('describes each comparison row with its count and noun', () => {
    const limits = { 'products.max': 20, 'workspaces.max': 1, 'members.max': 3, 'orders.max': 50 };
    expect(getPlanLimitPhrase(limits, 'products.max')).toBe('20 active products');
    expect(getPlanLimitPhrase(limits, 'workspaces.max')).toBe('1 workspace');
    expect(getPlanLimitPhrase(limits, 'members.max')).toBe('3 members');
    expect(getPlanLimitPhrase(limits, 'orders.max')).toBe('50 orders/month');
  });

  it('describes a null limit as unlimited', () => {
    expect(getPlanLimitPhrase({ 'products.max': null, 'orders.max': null }, 'products.max')).toBe(
      'Unlimited products'
    );
    expect(getPlanLimitPhrase({ 'products.max': null, 'orders.max': null }, 'orders.max')).toBe(
      'Unlimited orders'
    );
  });

  it('returns undefined when the plan does not state the limit', () => {
    expect(getPlanLimitPhrase({}, 'members.max')).toBeUndefined();
  });
});
