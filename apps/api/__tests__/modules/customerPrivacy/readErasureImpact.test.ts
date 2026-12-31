import { WorkspaceRole, permissionsForRole } from '@repo/contracts';
import type { SQL } from 'drizzle-orm';

import { CustomerPrivacyRequestError } from '../../../src/modules/customerPrivacy/errors';
import { readCustomerErasureImpact } from '../../../src/modules/customerPrivacy/readErasureImpact';

const IDS = {
  userId: '11111111-1111-4111-8111-111111111111',
  workspaceId: '33333333-3333-4333-8333-333333333333',
  memberId: '44444444-4444-4444-8444-444444444444',
  customerId: '22222222-2222-4222-8222-222222222222',
};
const ROW = {
  orders: '2',
  shippingSnapshots: 1,
  orderNotes: 1,
  internalNotes: 0,
  orderLineSnapshots: '3',
  paymentEntries: 2,
  paymentReferences: 1,
};

/** A read port that answers with the given rows and records every statement it was given. */
function fakeDb(rows: readonly unknown[]) {
  const execute = jest.fn<PromiseLike<readonly unknown[]>, [SQL]>().mockResolvedValue(rows);
  return { db: { execute }, execute };
}

describe('readCustomerErasureImpact', () => {
  it('returns only validated counts and the fixed policy markers, with one read statement', async () => {
    const { db, execute } = fakeDb([ROW]);
    const result = await readCustomerErasureImpact(db, {
      ...IDS,
      role: WorkspaceRole.OWNER,
      permissions: permissionsForRole(WorkspaceRole.OWNER),
    });
    expect(result).toEqual({
      counts: {
        orders: 2,
        shippingSnapshots: 1,
        orderNotes: 1,
        internalNotes: 0,
        orderLineSnapshots: 3,
        paymentEntries: 2,
        paymentReferences: 1,
      },
      orderHistoryBlocksErasure: true,
      execution: 'not_supported',
      financialRetentionPolicy: 'unresolved',
    });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('refuses a role without the privacy permission before querying', async () => {
    const { db, execute } = fakeDb([ROW]);
    await expect(
      readCustomerErasureImpact(db, {
        ...IDS,
        role: WorkspaceRole.AGENT,
        permissions: permissionsForRole(WorkspaceRole.AGENT),
      })
    ).rejects.toMatchObject({ kind: 'forbidden' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('treats a missing customer, stale membership or non-uuid id alike as not found', async () => {
    const admin = {
      role: WorkspaceRole.ADMIN,
      permissions: permissionsForRole(WorkspaceRole.ADMIN),
    };
    await expect(readCustomerErasureImpact(fakeDb([]).db, { ...IDS, ...admin })).rejects.toThrow(
      CustomerPrivacyRequestError
    );
    await expect(
      readCustomerErasureImpact(fakeDb([]).db, { ...IDS, ...admin })
    ).rejects.toMatchObject({ kind: 'not_found' });
    const { db, execute } = fakeDb([ROW]);
    await expect(
      readCustomerErasureImpact(db, { ...IDS, ...admin, customerId: 'nope' })
    ).rejects.toMatchObject({ kind: 'not_found' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('fails closed when the query row carries any column beyond the counts', async () => {
    const { db } = fakeDb([{ ...ROW, displayName: 'TEST-ONLY leak' }]);
    await expect(
      readCustomerErasureImpact(db, {
        ...IDS,
        role: WorkspaceRole.ADMIN,
        permissions: permissionsForRole(WorkspaceRole.ADMIN),
      })
    ).rejects.toThrow();
  });

  it('fails closed when stored counts are inconsistent rather than inventing a preview', async () => {
    const { db } = fakeDb([{ ...ROW, shippingSnapshots: 5 }]);
    await expect(
      readCustomerErasureImpact(db, {
        ...IDS,
        role: WorkspaceRole.ADMIN,
        permissions: permissionsForRole(WorkspaceRole.ADMIN),
      })
    ).rejects.toThrow();
  });
});
