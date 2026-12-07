import { z } from 'zod';

import { LIMIT_ENTITLEMENT_KEYS, type LimitEntitlementKey } from './entitlements';
import { PlanCode } from './enums';

/** The only currencies SellerDesk bills in; a seller's own business currency can be any ISO currency. */
export const BILLING_CURRENCIES = ['INR', 'USD'] as const;
export type BillingCurrency = (typeof BILLING_CURRENCIES)[number];

/** The country whose sellers are billed in INR; every other country is billed in USD. */
export const INR_BILLING_COUNTRY = 'IN';

/** The plan every billing account starts on. It is free and assigned by the server, never chosen. */
export const DEFAULT_PLAN_CODE = PlanCode.BASIC;

/** Limits the server enforces today. The onboarding plan comparison also lists the unenforced limits (products, members, orders), so this is not a display filter. */
export const ENFORCED_LIMIT_KEYS: readonly LimitEntitlementKey[] = ['workspaces.max'];

/** Limit values by entitlement key: an integer of 0 or more, or null for "not counted". */
export const planLimitsSchema = z.partialRecord(
  z.enum(LIMIT_ENTITLEMENT_KEYS),
  z.number().int().nonnegative().nullable()
);
export type PlanLimits = z.infer<typeof planLimitsSchema>;

/** One plan's commercial terms. Prices are integer minor units (paise or cents) per month in each billing currency; `proposedPrice` flags a value not yet confirmed. */
export type PlanDefinition = {
  code: PlanCode;
  name: string;
  prices: Record<BillingCurrency, number>;
  proposedPrice: boolean;
  purchaseEnabled: boolean;
  limits: PlanLimits;
};

/**
 * The only plan catalogue. The server snapshots a plan's limits into each subscription, and the plan screens read the
 * same values. The numbers, including every USD price, are dummy until docs/unified-inbox/06 Q-35b. `orders.max` counts orders per calendar month
 * and is not enforced yet.
 */
export const PLAN_CATALOGUE: Readonly<Record<PlanCode, PlanDefinition>> = {
  [PlanCode.BASIC]: {
    code: PlanCode.BASIC,
    name: 'Basic',
    prices: { INR: 0, USD: 0 },
    proposedPrice: false,
    purchaseEnabled: false,
    limits: { 'workspaces.max': 1, 'members.max': 1, 'products.max': 20, 'orders.max': 50 },
  },
  [PlanCode.GROWTH]: {
    code: PlanCode.GROWTH,
    name: 'Growth',
    prices: { INR: 99900, USD: 1200 },
    proposedPrice: false,
    purchaseEnabled: false,
    limits: { 'workspaces.max': 2, 'members.max': 3, 'products.max': null, 'orders.max': 500 },
  },
  [PlanCode.PRO]: {
    code: PlanCode.PRO,
    name: 'Pro',
    prices: { INR: 249900, USD: 2900 },
    proposedPrice: true,
    purchaseEnabled: false,
    limits: { 'workspaces.max': 5, 'members.max': null, 'products.max': null, 'orders.max': null },
  },
};

/** The plans in display order: the default first, then upward. */
export const PLAN_CODES_IN_ORDER: readonly PlanCode[] = [
  PlanCode.BASIC,
  PlanCode.GROWTH,
  PlanCode.PRO,
];

/** Reports whether a value is a known plan code. */
export function isPlanCode(value: unknown): value is PlanCode {
  return Object.values(PlanCode).includes(value as PlanCode);
}

/** Looks up a plan's terms, or undefined for a code the catalogue does not hold. */
export function getPlanDefinition(code: string): PlanDefinition | undefined {
  return isPlanCode(code) ? PLAN_CATALOGUE[code] : undefined;
}

/** Picks the billing currency from the seller's chosen country and currency: INR for India or an INR business, otherwise USD. */
export function getBillingCurrency({
  country,
  currency,
}: {
  country: string;
  currency: string;
}): BillingCurrency {
  return country === INR_BILLING_COUNTRY || currency === 'INR' ? 'INR' : 'USD';
}

/** Returns a plan's monthly price in minor units for a billing currency. */
export function getPlanPrice(plan: PlanDefinition, currency: BillingCurrency) {
  return plan.prices[currency];
}
