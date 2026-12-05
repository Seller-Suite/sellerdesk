import {
  PLANS_CATALOGUE,
  type PlanCatalogueConfig,
} from '../../../src/modules/entitlements/plansCatalogue';
import { getWorkspaceLimit } from '../../../src/modules/entitlements/utils';

/** A copy of the dev catalogue with a different signup block. */
function withSignup(signup: PlanCatalogueConfig['signup']): PlanCatalogueConfig {
  return { ...PLANS_CATALOGUE, signup };
}

describe('getWorkspaceLimit', () => {
  it('reads the limit of the signup trial plan from the catalogue', () => {
    const trial = PLANS_CATALOGUE.plans.find((plan) => plan.code === 'trial');
    expect(getWorkspaceLimit()).toBe(trial?.entitlements['workspaces.max']);
  });

  it('falls back to the initial plan when no trial plan is configured', () => {
    const free = PLANS_CATALOGUE.plans.find((plan) => plan.code === 'free');
    expect(getWorkspaceLimit(withSignup({ initialPlan: 'free' }))).toBe(
      free?.entitlements['workspaces.max']
    );
  });

  it('fails clearly when the configured plan does not exist', () => {
    expect(() => getWorkspaceLimit(withSignup({ initialPlan: 'missing' }))).toThrow(
      'no plan with code "missing"'
    );
  });
});
