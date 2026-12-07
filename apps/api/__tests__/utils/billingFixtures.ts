import type { PlanLimits } from '@repo/contracts';
import { billingAccounts, subscriptions, type Database } from '@repo/database';
import { and, eq, isNull } from 'drizzle-orm';

import { ensureBillingAccount } from '../../src/modules/entitlements/utils';

/** Inserts a billing account with the given owner, or with none, and returns its id. */
export async function insertBillingAccount(db: Database, ownerUserId: string | null = null) {
  const [account] = await db
    .insert(billingAccounts)
    .values({ ownerUserId })
    .returning({ id: billingAccounts.id });
  return account!.id;
}

/** Creates the user's billing account if it is missing, then replaces the limits on its current subscription. */
export async function setCurrentPlanLimits(db: Database, userId: string, limits: PlanLimits) {
  const billingAccountId = await ensureBillingAccount(db, userId);
  await db
    .update(subscriptions)
    .set({ limits })
    .where(
      and(eq(subscriptions.billingAccountId, billingAccountId), isNull(subscriptions.endedAt))
    );
  return billingAccountId;
}
