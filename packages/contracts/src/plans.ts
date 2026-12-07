import { z } from 'zod';

import { LIMIT_ENTITLEMENT_KEYS, type LimitEntitlementKey } from './entitlements';
import { PlanCode } from './enums';

/** The currency every plan price is quoted in. */
export const PLAN_CURRENCY = 'INR';

/** The plan every billing account starts on. It is free and assigned by the server, never chosen. */
export const DEFAULT_PLAN_CODE = PlanCode.BASIC;

/** Limits the server enforces today; the plan screens show only these so no unenforced promise is made. */
export const ENFORCED_LIMIT_KEYS: readonly LimitEntitlementKey[] = ['workspaces.max'];

/** Limit values by entitlement key: an integer of 0 or more, or null for "not counted". */
export const planLimitsSchema = z.partialRecord(
  z.enum(LIMIT_ENTITLEMENT_KEYS),
  z.number().int().nonnegative().nullable()
);
export type PlanLimits = z.infer<typeof planLimitsSchema>;

/** One plan's commercial terms. Prices are integer paise; `proposedPrice` flags a value not yet confirmed. */
export type PlanDefinition = {
  code: PlanCode;
  name: string;
  priceMinor: number;
  proposedPrice: boolean;
  purchaseEnabled: boolean;
  limits: PlanLimits;
};

/**
 * The only plan catalogue. The server snapshots a plan's limits into each subscription, and the plan screens read the
 * same values. The numbers are dummy until docs/unified-inbox/06 Q-35b. `orders.max` counts orders per calendar month
 * and is not enforced yet.
 */
export const PLAN_CATALOGUE: Readonly<Record<PlanCode, PlanDefinition>> = {
  [PlanCode.BASIC]: {
    code: PlanCode.BASIC,
    name: 'Basic',
    priceMinor: 0,
    proposedPrice: false,
    purchaseEnabled: false,
    limits: { 'workspaces.max': 1, 'members.max': 1, 'products.max': 20, 'orders.max': 50 },
  },
  [PlanCode.GROWTH]: {
    code: PlanCode.GROWTH,
    name: 'Growth',
    priceMinor: 99900,
    proposedPrice: false,
    purchaseEnabled: false,
    limits: { 'workspaces.max': 2, 'members.max': 3, 'products.max': null, 'orders.max': 500 },
  },
  [PlanCode.PRO]: {
    code: PlanCode.PRO,
    name: 'Pro',
    priceMinor: 249900,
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
