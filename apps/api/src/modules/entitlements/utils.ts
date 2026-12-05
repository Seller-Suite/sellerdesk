import { PLANS_CATALOGUE, type PlanCatalogueConfig } from './plansCatalogue';

/** Returns how many workspaces one user may own on the signup plan, or null when the plan does not count them. */
export function getWorkspaceLimit(catalogue: PlanCatalogueConfig = PLANS_CATALOGUE) {
  const planCode = catalogue.signup.trialPlan ?? catalogue.signup.initialPlan;
  const plan = catalogue.plans.find((entry) => entry.code === planCode);
  if (!plan) {
    throw new Error(`Plans catalogue has no plan with code "${planCode}".`);
  }
  return plan.entitlements['workspaces.max'];
}
