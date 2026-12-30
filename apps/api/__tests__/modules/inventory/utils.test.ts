import { WorkspaceRole, permissionsForRole, type Permission } from '@repo/contracts';

import {
  effectivePermissions,
  stockHistoryAccess,
  toStockHistoryItem,
  type StockHistoryRow,
} from '../../../src/modules/inventory/utils';

const ID = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';

const ROW: StockHistoryRow = {
  id: ID,
  kind: 'deduct',
  quantity: 3,
  reason: null,
  createdAt: new Date('2026-01-02T03:04:05.678Z'),
  variantId: ID,
  productId: ID,
  productName: 'Kurta',
  variantLabel: 'M',
  sku: 'KUR-1',
  orderId: ID,
  orderNumber: 'ORD-0001',
  actorMemberId: ID,
  actorDisplayName: 'Asha',
};

const ALL = { order: true, actor: true, note: true };

describe('effectivePermissions', () => {
  it('keeps only what the stored role grants and the request claims', () => {
    const claimed: Permission[] = ['products.read', 'products.write'];
    expect(effectivePermissions(WorkspaceRole.AGENT, claimed)).toEqual(['products.read']);
    expect(effectivePermissions(WorkspaceRole.ADMIN, claimed)).toEqual(claimed);
  });

  it('grants nothing for an unknown stored role', () => {
    expect(effectivePermissions('superuser', permissionsForRole(WorkspaceRole.OWNER))).toEqual([]);
  });
});

describe('stockHistoryAccess', () => {
  it('maps each optional field to its own permission', () => {
    expect(stockHistoryAccess(['products.read'])).toEqual({
      order: false,
      actor: false,
      note: false,
    });
    expect(stockHistoryAccess(['orders.read'])).toMatchObject({ order: true });
    expect(stockHistoryAccess(['members.view'])).toMatchObject({ actor: true });
    expect(stockHistoryAccess(['products.write'])).toMatchObject({ note: true });
  });
});

describe('toStockHistoryItem', () => {
  it('shapes a deduct with exact deltas and levels left null', () => {
    expect(toStockHistoryItem(ROW, ALL)).toEqual({
      id: ID,
      kind: 'deduct',
      source: 'order',
      occurredAt: '2026-01-02T03:04:05.678Z',
      variant: { id: ID, productId: ID, productName: 'Kurta', variantLabel: 'M', sku: 'KUR-1' },
      onHandDelta: -3,
      reservedDelta: -3,
      availableDelta: 0,
      availableBefore: null,
      availableAfter: null,
      order: { id: ID, orderNumber: 'ORD-0001' },
      actor: { memberId: ID, displayName: 'Asha' },
      note: null,
    });
  });

  it('hides the order, actor and note when the caller may not see them', () => {
    const item = toStockHistoryItem(
      { ...ROW, kind: 'adjustment', quantity: -2, reason: 'Damaged' },
      { order: false, actor: false, note: false }
    );
    expect(item).toMatchObject({ order: null, actor: null, note: null, onHandDelta: -2 });
  });

  it('shows the note and a null order for a manual adjustment', () => {
    const item = toStockHistoryItem(
      {
        ...ROW,
        kind: 'adjustment',
        quantity: 7,
        reason: 'Opening count',
        orderId: null,
        orderNumber: null,
      },
      ALL
    );
    expect(item).toMatchObject({
      source: 'manual_adjustment',
      note: 'Opening count',
      order: null,
      onHandDelta: 7,
    });
  });

  it('returns a null actor for a movement the ledger attributes to no member', () => {
    const item = toStockHistoryItem({ ...ROW, actorMemberId: null, actorDisplayName: null }, ALL);
    expect(item.actor).toBeNull();
  });
});
