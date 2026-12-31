import { WorkspaceRole, permissionsForRole } from '@repo/contracts';

import { readPaymentHistory } from '../../../src/modules/orderPayments/readPaymentHistory';
import { argsOf, createFakeDatabase } from '../../utils/fakeDatabase';
import { MEMBER_ID, WORKSPACE_ID } from '../../utils/workspaceTestApp';

const ORDER_ID = '5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const USER_ID = '1b2c3d4e-5f60-4a71-8b82-93a4b5c6d7e8';
const request = {
  userId: USER_ID,
  workspaceId: WORKSPACE_ID,
  memberId: MEMBER_ID,
  permissions: permissionsForRole(WorkspaceRole.AGENT),
  orderId: ORDER_ID,
  query: { limit: 1 },
};
const member = { role: WorkspaceRole.AGENT };
const order = { id: ORDER_ID };
const recordedAt = new Date('2026-12-01T10:00:00.000Z');
const first = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  recordedAt,
  kind: 'refund',
  amountMinor: 100,
  method: 'cash',
  recordedByMemberId: MEMBER_ID,
};
const last = { ...first, id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', kind: 'payment' };

describe('readPaymentHistory', () => {
  it('returns a bounded page with the last exposed entry as cursor, using only read queries', async () => {
    const { db, calls } = createFakeDatabase([[member], [order], [first, last]]);
    expect(await readPaymentHistory(db, request)).toEqual({
      items: [{ ...first, recordedAt: recordedAt.toISOString() }],
      nextCursor: first.id,
    });
    expect(argsOf(calls, 'limit')).toEqual([[2]]);
    for (const mutator of ['insert', 'update', 'delete', 'execute']) {
      expect(argsOf(calls, mutator)).toEqual([]);
    }
  });

  it('resolves a cursor only after authorization and order existence; ends the last page', async () => {
    const { db, calls } = createFakeDatabase([[member], [order], [first], [last]]);
    expect(
      await readPaymentHistory(db, { ...request, query: { limit: 1, cursor: first.id } })
    ).toEqual({
      items: [{ ...last, recordedAt: recordedAt.toISOString() }],
      nextCursor: null,
    });
    expect(argsOf(calls, 'where')).toHaveLength(4);
  });

  it('returns empty history for an existing order with no entries', async () => {
    const { db } = createFakeDatabase([[member], [order], []]);
    expect(await readPaymentHistory(db, request)).toEqual({ items: [], nextCursor: null });
  });

  it('rejects invalid trust inputs before reading', async () => {
    for (const invalid of [
      { permissions: [] },
      { workspaceId: 'bad' },
      { memberId: 'bad' },
      { userId: 'bad' },
      { userId: '' },
    ]) {
      const { db, calls } = createFakeDatabase([]);
      await expect(readPaymentHistory(db, { ...request, ...invalid })).rejects.toMatchObject({
        kind: 'forbidden',
      });
      expect(calls).toEqual([]);
    }
    const { db, calls } = createFakeDatabase([]);
    await expect(readPaymentHistory(db, { ...request, orderId: 'bad' })).rejects.toMatchObject({
      kind: 'not_found',
    });
    expect(calls).toEqual([]);
  });

  it('rejects stale or invalid membership, missing order, and a foreign or invalid cursor without reading entries', async () => {
    for (const result of [[], [{ role: 'unknown' }]]) {
      const { db } = createFakeDatabase([result]);
      await expect(readPaymentHistory(db, request)).rejects.toMatchObject({ kind: 'forbidden' });
    }
    const missing = createFakeDatabase([[member], []]);
    await expect(readPaymentHistory(missing.db, request)).rejects.toMatchObject({
      kind: 'not_found',
    });
    const foreign = createFakeDatabase([[member], [order], []]);
    await expect(
      readPaymentHistory(foreign.db, { ...request, query: { limit: 1, cursor: first.id } })
    ).rejects.toMatchObject({ kind: 'validation_failed', fields: { cursor: expect.any(String) } });
    expect(argsOf(foreign.calls, 'limit')).toEqual([]);
  });
});
