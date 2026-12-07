import {
  DEFAULT_PLAN_CODE,
  BILLING_CURRENCIES,
  ENFORCED_LIMIT_KEYS,
  getBillingCurrency,
  getPlanDefinition,
  getPlanPrice,
  isPlanCode,
  LIMIT_ENTITLEMENT_KEYS,
  PLAN_CATALOGUE,
  PLAN_CODES_IN_ORDER,
  planLimitsSchema,
  PlanCode,
  roleHasPermission,
  WorkspaceRole,
} from '../src';

describe('plan catalogue', () => {
  it('holds exactly one entry per plan code, keyed by its own code', () => {
    expect(Object.keys(PLAN_CATALOGUE).sort()).toEqual(Object.values(PlanCode).sort());
    for (const [key, plan] of Object.entries(PLAN_CATALOGUE)) {
      expect(plan.code).toBe(key);
    }
  });

  it('lists every plan once, default first', () => {
    expect([...PLAN_CODES_IN_ORDER].sort()).toEqual(Object.values(PlanCode).sort());
    expect(PLAN_CODES_IN_ORDER[0]).toBe(DEFAULT_PLAN_CODE);
  });

  it('makes the default plan free and never purchasable, because the server assigns it', () => {
    const plan = PLAN_CATALOGUE[DEFAULT_PLAN_CODE];
    for (const currency of BILLING_CURRENCIES) expect(getPlanPrice(plan, currency)).toBe(0);
    expect(plan.purchaseEnabled).toBe(false);
  });

  it('prices every plan in every billing currency as a non-negative integer of minor units', () => {
    for (const plan of Object.values(PLAN_CATALOGUE)) {
      expect(Object.keys(plan.prices).sort()).toEqual([...BILLING_CURRENCIES].sort());
      for (const currency of BILLING_CURRENCIES) {
        const price = getPlanPrice(plan, currency);
        expect(Number.isInteger(price)).toBe(true);
        expect(price).toBeGreaterThanOrEqual(0);
      }
      expect(planLimitsSchema.safeParse(plan.limits).success).toBe(true);
    }
  });

  it('states a limit for every enforced key on every plan, so enforcement can never fall through', () => {
    for (const plan of Object.values(PLAN_CATALOGUE)) {
      for (const key of ENFORCED_LIMIT_KEYS) {
        expect(plan.limits[key]).not.toBeUndefined();
      }
    }
  });

  it('only uses registered limit keys', () => {
    for (const plan of Object.values(PLAN_CATALOGUE)) {
      for (const key of Object.keys(plan.limits)) {
        expect(LIMIT_ENTITLEMENT_KEYS).toContain(key);
      }
    }
  });
});

describe('billing currency', () => {
  it.each([
    ['IN', 'INR', 'INR'],
    ['IN', 'USD', 'INR'],
    ['IN', 'EUR', 'INR'],
    ['GB', 'INR', 'INR'],
    ['US', 'USD', 'USD'],
    ['GB', 'GBP', 'USD'],
    ['AE', 'AED', 'USD'],
  ])('bills a %s business selling in %s in %s', (country, currency, expected) => {
    expect(getBillingCurrency({ country, currency })).toBe(expected);
  });

  it('only ever returns a currency SellerDesk bills in', () => {
    expect(BILLING_CURRENCIES).toEqual(['INR', 'USD']);
  });
});

describe('plan lookup', () => {
  it('recognises plan codes and rejects anything else', () => {
    expect(isPlanCode('basic')).toBe(true);
    expect(isPlanCode('platinum')).toBe(false);
    expect(isPlanCode(undefined)).toBe(false);
  });

  it('returns the definition for a known code and undefined for an unknown one', () => {
    expect(getPlanDefinition('growth')).toBe(PLAN_CATALOGUE[PlanCode.GROWTH]);
    expect(getPlanDefinition('platinum')).toBeUndefined();
  });
});

describe('plan limits schema', () => {
  it('accepts counts and null, and rejects negatives, fractions, unknown keys and non-objects', () => {
    expect(planLimitsSchema.safeParse({ 'workspaces.max': 0, 'members.max': null }).success).toBe(
      true
    );
    expect(planLimitsSchema.safeParse({ 'workspaces.max': -1 }).success).toBe(false);
    expect(planLimitsSchema.safeParse({ 'workspaces.max': 1.5 }).success).toBe(false);
    expect(planLimitsSchema.safeParse({ 'seats.max': 1 }).success).toBe(false);
    expect(planLimitsSchema.safeParse([]).success).toBe(false);
    expect(planLimitsSchema.safeParse('x').success).toBe(false);
  });
});

describe('plan purchase permission', () => {
  it('is held by owners and admins only', () => {
    expect(roleHasPermission(WorkspaceRole.OWNER, 'plan.purchase')).toBe(true);
    expect(roleHasPermission(WorkspaceRole.ADMIN, 'plan.purchase')).toBe(true);
    expect(roleHasPermission(WorkspaceRole.MODERATOR, 'plan.purchase')).toBe(false);
    expect(roleHasPermission(WorkspaceRole.AGENT, 'plan.purchase')).toBe(false);
  });
});
