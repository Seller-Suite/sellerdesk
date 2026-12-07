import type { IconName } from '@repo/ui';
import type { LimitEntitlementKey } from '@repo/contracts';

/** The words around a limit's number on a plan card, such as "1 workspace" and "2 workspaces". `unlimited` replaces "Unlimited <plural>" when that reads badly. */
export type PlanLimitNoun = {
  singular: string;
  plural: string;
  unlimited?: string;
};

/** One row of the plan comparison: the limit it shows, its icon and the explanation beside it. */
export type PlanFeatureRow = {
  key: LimitEntitlementKey;
  icon: IconName;
  title: string;
  description: string;
  noun: PlanLimitNoun;
};
