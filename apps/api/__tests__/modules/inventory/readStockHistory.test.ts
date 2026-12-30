import { WorkspaceRole, permissionsForRole } from '@repo/contracts';

import { ORDER_READ_TRANSACTION } from '../../../src/modules/orders/constants';
import {
  decodeStockHistoryCursor,
  encodeStockHistoryCursor,
  normalizeStockHistoryFilters,
} from '../../../src/modules/inventory/cursor';
import { StockHistoryRequestError } from '../../../src/modules/inventory/errors';
import { readStockHistory } from '../../../src/modules/inventory/readStockHistory';
import type { StockHistoryRequest } from '../../../src/modules/inventory/types';
import type { StockHistoryRow } from '../../../src/modules/inventory/utils';
import { argsOf, createFakeDatabase } from '../../utils/fakeDatabase';

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const MEMBER = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const PRODUCT = '44444444-4444-4444-8444-444444444444';
const VARIANT = '55555555-5555-4555-8555-555555555555';
const ID = '66666666-6666-4666-8666-666666666666';
const ANCHOR_ID = '77777777-7777-4777-8777-777777777777';
const CREATED = new Date('2026-12-01T10:00:00.000Z');
const ANCHOR = new Date('2026-12-02T10:00:00.000Z');
const ROW: StockHistoryRow = {
  id: ID,
  kind: 'adjustment',
  quantity: 2,
  reason: 'Test-only stock note',
  createdAt: CREATED,
  variantId: VARIANT,
  productId: PRODUCT,
  productName: 'Test product',
  variantLabel: null,
  sku: null,
  orderId: null,
  orderNumber: null,
  actorMemberId: MEMBER,
  actorDisplayName: 'Test member',
};
const request: StockHistoryRequest = {
  workspaceId: WORKSPACE,
  memberId: MEMBER,
  userId: USER,
  permissions: permissionsForRole(WorkspaceRole.OWNER),
  query: { limit: 1 },
};
const FILTERS = {
  limit: 1,
  productId: PRODUCT,
  variantId: VARIANT,
  from: '2026-11-01T00:00:00.000Z',
  to: '2026-12-31T00:00:00.000Z',
};
const normalized = normalizeStockHistoryFilters(FILTERS);
const token = encodeStockHistoryCursor(WORKSPACE, normalized, {
  id: ANCHOR_ID,
  createdAtMs: ANCHOR.getTime(),
});
const OWNER = [{ role: WorkspaceRole.OWNER }];

describe('readStockHistory', () => {
  it.each([{ permissions: [] }, { workspaceId: 'bad' }, { memberId: 'bad' }, { userId: 'bad' }])(
    'refuses invalid scope before opening a transaction: %j',
    async (override) => {
      const { db } = createFakeDatabase([]);
      const transaction = jest.spyOn(db, 'transaction');
      await expect(readStockHistory(db, { ...request, ...override })).rejects.toMatchObject({
        kind: 'forbidden',
      });
      expect(transaction).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['missing', []],
    ['unknown role', [{ role: 'unknown' }]],
  ])('denies %s stored membership', async (_label, memberRows) => {
    const { db, calls } = createFakeDatabase([memberRows]);
    await expect(readStockHistory(db, request)).rejects.toBeInstanceOf(StockHistoryRequestError);
    expect(argsOf(calls, 'limit')).toHaveLength(0);
    expect(argsOf(calls, 'where')).toHaveLength(1);
  });

  it('intersects permissions with stored role and masks private fields without writing', async () => {
    const { db, calls } = createFakeDatabase([
      [{ role: WorkspaceRole.AGENT }],
      [{ ...ROW, orderId: ID, orderNumber: 'ORD-1' }],
    ]);
    const transaction = jest.spyOn(db, 'transaction');
    const result = await readStockHistory(db, {
      ...request,
      permissions: ['products.read', 'products.write'],
    });
    expect(result).toMatchObject({
      nextCursor: null,
      access: { order: false, actor: false, note: false },
      items: [{ order: null, actor: null, note: null }],
    });
    expect(transaction).toHaveBeenCalledWith(expect.any(Function), ORDER_READ_TRANSACTION);
    expect(argsOf(calls, 'limit')).toEqual([[2]]);
    expect(argsOf(calls, 'insert')).toHaveLength(0);
    expect(argsOf(calls, 'update')).toHaveLength(0);
    expect(argsOf(calls, 'delete')).toHaveLength(0);
  });

  it('validates a filtered anchor and returns the next cursor from the last included row', async () => {
    const { db, calls } = createFakeDatabase([
      OWNER,
      [{ id: ANCHOR_ID, createdAt: ANCHOR }],
      [ROW, { ...ROW, id: ANCHOR_ID }],
    ]);
    const page = await readStockHistory(db, { ...request, query: { ...FILTERS, cursor: token } });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({ id: ID, note: ROW.reason, actor: { memberId: MEMBER } });
    expect(decodeStockHistoryCursor(page.nextCursor!, WORKSPACE, normalized)).toEqual({
      id: ID,
      createdAtMs: CREATED.getTime(),
    });
    expect(argsOf(calls, 'where')).toHaveLength(3);
    expect(argsOf(calls, 'limit')).toEqual([[2]]);
  });

  it.each([
    ['missing anchor', []],
    ['wrong time', [{ id: ANCHOR_ID, createdAt: CREATED }]],
  ])('rejects a checksum-valid cursor with %s before reading a page', async (_label, anchors) => {
    const { db, calls } = createFakeDatabase([OWNER, anchors]);
    await expect(
      readStockHistory(db, { ...request, query: { ...FILTERS, cursor: token } })
    ).rejects.toMatchObject({ kind: 'validation_failed' });
    expect(argsOf(calls, 'where')).toHaveLength(2);
    expect(argsOf(calls, 'limit')).toHaveLength(0);
  });

  it('refuses a cursor for different filters without looking up the anchor', async () => {
    const { db, calls } = createFakeDatabase([OWNER]);
    await expect(
      readStockHistory(db, { ...request, query: { limit: 1, cursor: token } })
    ).rejects.toMatchObject({ kind: 'validation_failed' });
    expect(argsOf(calls, 'where')).toHaveLength(1);
    expect(argsOf(calls, 'limit')).toHaveLength(0);
  });
});
