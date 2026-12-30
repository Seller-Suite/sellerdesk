import { CUSTOMER_PICKER_LIMIT, WorkspaceRole, permissionsForRole } from '@repo/contracts';

import { searchOrderCustomers } from '../../../src/modules/orderCustomers/searchCustomers';
import { argsOf, createFakeDatabase } from '../../utils/fakeDatabase';
import { MEMBER_ID, WORKSPACE_ID } from '../../utils/workspaceTestApp';

const userId = '11111111-1111-4111-8111-111111111111';
const member = { role: WorkspaceRole.AGENT };
const item = {
  customerId: '22222222-2222-4222-8222-222222222222',
  displayName: 'TEST-ONLY Customer',
  phoneLast4: '0100',
};
const request = {
  workspaceId: WORKSPACE_ID,
  memberId: MEMBER_ID,
  userId,
  permissions: permissionsForRole(WorkspaceRole.AGENT),
  body: { search: 'Customer' },
};

describe('searchOrderCustomers', () => {
  it('reads only the bounded minimal selection, and signals that a more precise search is needed', async () => {
    const { db, calls } = createFakeDatabase([
      [member],
      Array.from({ length: CUSTOMER_PICKER_LIMIT + 1 }, () => item),
    ]);
    await expect(searchOrderCustomers(db, request)).resolves.toEqual({
      items: Array.from({ length: CUSTOMER_PICKER_LIMIT }, () => item),
      hasMore: true,
    });
    expect(argsOf(calls, 'limit')).toEqual([[CUSTOMER_PICKER_LIMIT + 1]]);
    expect(argsOf(calls, 'where')).toHaveLength(2);
    for (const mutator of ['insert', 'update', 'delete', 'execute'])
      expect(argsOf(calls, mutator)).toEqual([]);
  });

  it.each(['TEST-ONLY Name', '+1 (202) 555-0100', '12-', '1234567890123456', 'A!_%'])(
    'handles literal or phone-like search %s with no results',
    async (search) => {
      const { db } = createFakeDatabase([[member], []]);
      await expect(searchOrderCustomers(db, { ...request, body: { search } })).resolves.toEqual({
        items: [],
        hasMore: false,
      });
    }
  );

  it('refuses incomplete permissions, invalid IDs or bad search before database queries', async () => {
    for (const bad of [
      { workspaceId: 'bad' },
      { memberId: 'bad' },
      { userId: 'bad' },
      { permissions: ['orders.create'] as const },
    ]) {
      const { db, calls } = createFakeDatabase([]);
      await expect(searchOrderCustomers(db, { ...request, ...bad })).rejects.toMatchObject({
        kind: 'forbidden',
      });
      expect(calls).toHaveLength(0);
    }
    const { db, calls } = createFakeDatabase([]);
    await expect(
      searchOrderCustomers(db, { ...request, body: { search: 'x' } })
    ).rejects.toMatchObject({ kind: 'validation_failed' });
    expect(calls).toHaveLength(0);
    await expect(
      searchOrderCustomers(db, { ...request, body: { search: 'abc\u0000' } })
    ).rejects.toMatchObject({ kind: 'validation_failed' });
    expect(calls).toHaveLength(0);
  });

  it.each([{ rows: [] }, { rows: [{ role: 'unknown' }] }])(
    'refuses a stale or invalid current role without reading customer details',
    async ({ rows }) => {
      const { db, calls } = createFakeDatabase([rows]);
      await expect(searchOrderCustomers(db, request)).rejects.toMatchObject({ kind: 'forbidden' });
      expect(argsOf(calls, 'limit')).toHaveLength(0);
    }
  );
});
