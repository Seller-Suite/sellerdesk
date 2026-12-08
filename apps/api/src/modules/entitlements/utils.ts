import {
  BillingAccountStatus,
  DEFAULT_PLAN_CODE,
  getPlanDefinition,
  getPlanPrice,
  PLAN_CATALOGUE,
  planLimitsSchema,
  SubscriptionSource,
  type BillingCurrency,
  type LimitEntitlementKey,
  type PlanCode,
  type PlanLimits,
} from '@repo/contracts';
import { billingAccounts, subscriptions } from '@repo/database';
import { and, eq, isNull, sql } from 'drizzle-orm';

import { PlanConfigurationError } from './errors';
import type { DatabaseExecutor } from './types';

/** Returns the id of the user's billing account, creating it in the given currency with a free default subscription when missing; an existing account keeps its currency. */
export async function ensureBillingAccount(
  executor: DatabaseExecutor,
  userId: string,
  currency: BillingCurrency
) {
  const [existing] = await executor
    .select({ id: billingAccounts.id })
    .from(billingAccounts)
    .where(eq(billingAccounts.ownerUserId, userId));
  if (existing) return existing.id;

  // A nested call becomes a savepoint, so the account and its subscription are written together or not at all.
  return executor.transaction(async (tx) => {
    const [created] = await tx
      .insert(billingAccounts)
      .values({ ownerUserId: userId, currency })
      .onConflictDoNothing({
        target: billingAccounts.ownerUserId,
        where: sql`${billingAccounts.ownerUserId} is not null`,
      })
      .returning({ id: billingAccounts.id });

    if (!created) {
      // A concurrent first call won the unique index; its account and subscription are committed together.
      const [winner] = await tx
        .select({ id: billingAccounts.id })
        .from(billingAccounts)
        .where(eq(billingAccounts.ownerUserId, userId));
      if (!winner) throw new PlanConfigurationError('The billing account could not be created.');
      return winner.id;
    }

    await tx.insert(subscriptions).values({
      billingAccountId: created.id,
      planCode: DEFAULT_PLAN_CODE,
      source: SubscriptionSource.SYSTEM,
      limits: PLAN_CATALOGUE[DEFAULT_PLAN_CODE].limits,
      priceMinor: getPlanPrice(PLAN_CATALOGUE[DEFAULT_PLAN_CODE], currency),
      currency,
    });
    return created.id;
  });
}

/** Locks the billing account row until the transaction ends, so concurrent creates are counted one after the other. */
export async function lockBillingAccount(
  executor: DatabaseExecutor,
  billingAccountId: string
): Promise<{ status: BillingAccountStatus }> {
  const [account] = await executor
    .select({ status: billingAccounts.status })
    .from(billingAccounts)
    .where(eq(billingAccounts.id, billingAccountId))
    .for('update');
  if (!account) throw new PlanConfigurationError('The billing account does not exist.');
  if (!Object.values(BillingAccountStatus).includes(account.status as BillingAccountStatus)) {
    throw new PlanConfigurationError('The billing account holds an unknown status.');
  }
  return { status: account.status as BillingAccountStatus };
}

/** Reads the account's current subscription; a missing row, unknown plan code or malformed limits fail closed. */
export async function getCurrentSubscription(
  executor: DatabaseExecutor,
  billingAccountId: string
): Promise<{ planCode: PlanCode; limits: PlanLimits }> {
  const [subscription] = await executor
    .select({ planCode: subscriptions.planCode, limits: subscriptions.limits })
    .from(subscriptions)
    .where(
      and(eq(subscriptions.billingAccountId, billingAccountId), isNull(subscriptions.endedAt))
    );
  if (!subscription) throw new PlanConfigurationError('The billing account has no subscription.');

  const plan = getPlanDefinition(subscription.planCode);
  if (!plan) throw new PlanConfigurationError('The subscription holds an unknown plan code.');
  const limits = planLimitsSchema.safeParse(subscription.limits);
  if (!limits.success) throw new PlanConfigurationError('The subscription limits are malformed.');
  return { planCode: plan.code, limits: limits.data };
}

/** Reads one limit from a subscription's snapshot: a number, or null when the plan does not count it. */
export function getLimit(limits: PlanLimits, key: LimitEntitlementKey) {
  const value = limits[key];
  if (value === undefined) {
    throw new PlanConfigurationError(`The subscription has no "${key}" limit.`);
  }
  return value;
}

/** Resolves how many workspaces the billing account may hold; a suspended account returns 0 before its plan is read (docs/unified-inbox/07 EN-10). */
export async function getWorkspaceLimit(
  executor: DatabaseExecutor,
  billingAccountId: string,
  status: BillingAccountStatus
) {
  // Suspension is checked first, so a suspended account never needs a workspaces.max key in its snapshot.
  if (status === BillingAccountStatus.SUSPENDED) return 0;
  const { limits } = await getCurrentSubscription(executor, billingAccountId);
  return getLimit(limits, 'workspaces.max');
}
