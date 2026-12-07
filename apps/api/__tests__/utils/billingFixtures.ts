import type { BillingCurrency, PlanLimits } from '@repo/contracts';
import { billingAccounts, subscriptions, type Database } from '@repo/database';
import { and, eq, isNull } from 'drizzle-orm';

import { ensureBillingAccount } from '../../src/modules/entitlements/utils';

/** Inserts a billing account in the given currency (INR by default) with the given owner, or with none, and returns its id. */
export async function insertBillingAccount(
  db: Database,
  ownerUserId: string | null = null,
  currency: BillingCurrency = 'INR'
) {
  const [account] = await db
    .insert(billingAccounts)
    .values({ ownerUserId, currency })
    .returning({ id: billingAccounts.id });
  return account!.id;
}

/** Creates the user's billing account in the given currency (INR by default) if it is missing, then replaces the limits on its current subscription. */
export async function setCurrentPlanLimits(
  db: Database,
  userId: string,
  limits: PlanLimits,
  currency: BillingCurrency = 'INR'
) {
  const billingAccountId = await ensureBillingAccount(db, userId, currency);
  await db
    .update(subscriptions)
    .set({ limits })
    .where(
      and(eq(subscriptions.billingAccountId, billingAccountId), isNull(subscriptions.endedAt))
    );
  return billingAccountId;
}
