import { type BillingCurrency, ENFORCED_LIMIT_KEYS, type PlanLimits } from '@repo/contracts';

import { PLAN_LIMIT_NOUNS, PLAN_PRICE_COPY, PLAN_PRICE_LOCALES } from './constants';
import type { PlanLimitNoun } from './types';

/** Formats a monthly price in minor units for a billing currency, or "Free" for zero; whole amounts show no decimals. */
export function formatPlanPrice(priceMinor: number, currency: BillingCurrency): string {
  if (priceMinor === 0) return PLAN_PRICE_COPY.free;
  // Both bounds are set so the digits never depend on the engine's default minimum for the currency.
  const fractionDigits = priceMinor % 100 === 0 ? 0 : 2;
  const amount = new Intl.NumberFormat(PLAN_PRICE_LOCALES[currency], {
    style: 'currency',
    currency,
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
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
