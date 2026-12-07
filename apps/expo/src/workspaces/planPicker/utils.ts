import { ENFORCED_LIMIT_KEYS, PLAN_CURRENCY, type PlanLimits } from '@repo/contracts';

import { PLAN_LIMIT_NOUNS, PLAN_PRICE_COPY } from './constants';
import type { PlanLimitNoun } from './types';

/** Formats a price in paise as a per-month amount in the plan currency, or "Free" for a zero price. */
export function formatPlanPrice(priceMinor: number): string {
  if (priceMinor === 0) return PLAN_PRICE_COPY.free;
  const amount = new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: PLAN_CURRENCY,
    maximumFractionDigits: priceMinor % 100 === 0 ? 0 : 2,
  }).format(priceMinor / 100);
  return `${amount}${PLAN_PRICE_COPY.perMonth}`;
}

/** Describes one limit by its count and noun; null is "Unlimited", and only exactly one takes the singular noun. */
export function formatLimitPhrase(value: number | null, noun: PlanLimitNoun): string {
  if (value === null) return `Unlimited ${noun.plural}`;
  return `${value} ${value === 1 ? noun.singular : noun.plural}`;
}

/** Lists the phrases for the limits the server enforces, in ENFORCED_LIMIT_KEYS order; a limit without a value or a noun is skipped. */
export function getEnforcedLimitPhrases(limits: PlanLimits): string[] {
  return ENFORCED_LIMIT_KEYS.flatMap((key) => {
    const noun = PLAN_LIMIT_NOUNS[key];
    const value = limits[key];
    return noun && value !== undefined ? [formatLimitPhrase(value, noun)] : [];
  });
}
