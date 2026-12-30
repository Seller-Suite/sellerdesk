import { customerErasureImpactResponseSchema } from '@repo/contracts';
import type { SQL } from 'drizzle-orm';

import { previewCustomerOrderErasure } from '../customers/orderErasureImpact';
import { CustomerPrivacyRequestError } from './errors';
import type { ErasureImpactReader } from './types';

/** The read-only slice of the database the preview needs; no writes or transactions are reachable. */
type ReadDatabase = { execute(query: SQL): PromiseLike<readonly unknown[]> };

/**
 * Reuses the existing order erasure impact service and returns only its validated counts and fixed
 * policy markers. A missing, other-tenant or malformed customer and a stale membership are all not found.
 */
export async function readCustomerErasureImpact(
  db: ReadDatabase,
  {
    userId,
    workspaceId,
    memberId,
    role,
    permissions,
    customerId,
  }: Parameters<ErasureImpactReader>[0]
): ReturnType<ErasureImpactReader> {
  const result = await previewCustomerOrderErasure(
    db,
    { userId, workspace: { workspaceId, memberId, role, permissions: [...permissions] } },
    customerId
  );
  if (result.status !== 'preview') throw new CustomerPrivacyRequestError(result.status);
  return customerErasureImpactResponseSchema.parse({
    counts: result.counts,
    orderHistoryBlocksErasure: result.orderHistoryBlocksErasure,
    execution: result.execution,
    financialRetentionPolicy: result.financialRetentionPolicy,
  });
}
