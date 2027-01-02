import { roleHasPermission } from '@repo/contracts';
import type { Database } from '@repo/database';

import type { SessionUserReader } from '../../src/middleware/types';
import type { PaymentHistoryActorCapture } from '../../src/modules/orderPayments/types';
import { createWriteCapabilitySnapshotReader } from '../../src/modules/workspaces/readWriteCapabilitySnapshot';

/** These existing integration fixtures intentionally replace Better Auth with a static test identity.
 * Keep that boundary explicit: this test-only capture does not claim real session revocation proof.
 * Its single final database read still verifies the active exact workspace/member/role. */
export function fixturePaymentHistoryActor(
  db: Database,
  readUser: SessionUserReader
): PaymentHistoryActorCapture {
  const readSnapshot = createWriteCapabilitySnapshotReader(db);
  return async (headers, expectedUserId) => {
    if ((await readUser(headers))?.id !== expectedUserId) return null;
    return {
      async verify({ workspaceId, memberId, role }) {
        const snapshot = await readSnapshot(workspaceId, expectedUserId);
        if (!snapshot || snapshot.memberId !== memberId) return 'no_member';
        return snapshot.role === role && roleHasPermission(snapshot.role, 'orders.read')
          ? 'active'
          : 'forbidden';
      },
    };
  };
}
