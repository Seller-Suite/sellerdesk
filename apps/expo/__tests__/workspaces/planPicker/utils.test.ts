import { ENFORCED_LIMIT_KEYS } from '@repo/contracts';

import { PLAN_LIMIT_NOUNS } from '@/workspaces/planPicker/constants';
import {
  formatLimitPhrase,
  formatPlanPrice,
  getEnforcedLimitPhrases,
} from '@/workspaces/planPicker/utils';

const WORKSPACE_NOUN = { singular: 'workspace', plural: 'workspaces' };

describe('PLAN_LIMIT_NOUNS', () => {
  it('gives every enforced limit a noun, so an enforced limit can never be silently dropped from the cards', () => {
    for (const key of ENFORCED_LIMIT_KEYS) {
      expect(PLAN_LIMIT_NOUNS[key]).not.toBeNull();
    }
  });
});

describe('formatPlanPrice', () => {
  it('shows a zero price as free', () => {
    expect(formatPlanPrice(0)).toBe('Free');
  });

  it('formats whole rupees from paise without decimals', () => {
    expect(formatPlanPrice(50000)).toBe('₹500/month');
  });

  it('keeps paise when the amount has them', () => {
    expect(formatPlanPrice(12345)).toBe('₹123.45/month');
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

describe('getEnforcedLimitPhrases', () => {
  it('describes the enforced workspace limit with its count', () => {
    expect(getEnforcedLimitPhrases({ 'workspaces.max': 3 })).toEqual(['3 workspaces']);
    expect(getEnforcedLimitPhrases({ 'workspaces.max': 1 })).toEqual(['1 workspace']);
  });

  it('describes a null workspace limit as unlimited', () => {
    expect(getEnforcedLimitPhrases({ 'workspaces.max': null })).toEqual(['Unlimited workspaces']);
  });

  it('leaves out members, products and orders even when their values are present', () => {
    expect(
      getEnforcedLimitPhrases({
        'workspaces.max': 2,
        'members.max': 9,
        'products.max': null,
        'orders.max': 100,
      })
    ).toEqual(['2 workspaces']);
  });

  it('describes nothing when the workspace limit is missing', () => {
    expect(getEnforcedLimitPhrases({ 'members.max': 9 })).toEqual([]);
  });
});
