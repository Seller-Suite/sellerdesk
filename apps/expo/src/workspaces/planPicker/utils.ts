import type { BillingCurrency, LimitEntitlementKey, PlanLimits } from '@repo/contracts';

import { PLAN_FEATURE_ROWS, PLAN_PRICE_COPY, PLAN_PRICE_LOCALES } from './constants';
import type { PlanLimitNoun } from './types';

/** Formats a monthly price in minor units for a billing currency, or "Free" for zero; whole amounts show no decimals. */
export function formatPlanAmount(priceMinor: number, currency: BillingCurrency): string {
  if (priceMinor === 0) return PLAN_PRICE_COPY.free;
  // Both bounds are set so the digits never depend on the engine's default minimum for the currency.
  const fractionDigits = priceMinor % 100 === 0 ? 0 : 2;
  return new Intl.NumberFormat(PLAN_PRICE_LOCALES[currency], {
    style: 'currency',
    currency,
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).format(priceMinor / 100);
}

/** Formats a price with its per-month suffix, or "Free" for zero. */
export function formatPlanPrice(priceMinor: number, currency: BillingCurrency): string {
  const amount = formatPlanAmount(priceMinor, currency);
  return priceMinor === 0 ? amount : `${amount}${PLAN_PRICE_COPY.perMonth}`;
}

/** Describes one limit by its count and noun; null is "Unlimited", and only exactly one takes the singular noun. */
export function formatLimitPhrase(value: number | null, noun: PlanLimitNoun): string {
  if (value === null) return noun.unlimited ?? `Unlimited ${noun.plural}`;
  return `${value} ${value === 1 ? noun.singular : noun.plural}`;
}

/** Describes a plan's value for one comparison row, or undefined when the plan does not state that limit. */
export function getPlanLimitPhrase(
  limits: PlanLimits,
  key: LimitEntitlementKey
): string | undefined {
  const row = PLAN_FEATURE_ROWS.find((featureRow) => featureRow.key === key);
  const value = limits[key];
  return row && value !== undefined ? formatLimitPhrase(value, row.noun) : undefined;
}
