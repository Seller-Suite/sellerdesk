import type { WorkspaceWriteCapabilities } from '@repo/contracts';

import { createStockAdjustmentPermissionKey } from '@/inventory/stockAdjustmentDraft';
import {
  createStockAdjustmentCapability,
  createStockAdjustmentOpenId,
  createStockAdjustmentStock,
  readStockAdjustmentProof,
} from '@/inventory/stockAdjustmentMount/utils';
import type { StockVariant } from '@/inventory/stockWorkspace/types';

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const VARIANT = '44444444-4444-4444-8444-444444444444';
const permissions = ['products.write', 'products.read'];
const scope = {
  userId: 'TEST-ONLY user',
  sessionId: 'TEST-ONLY session',
  openId: 'open-1',
  workspaceId: WORKSPACE,
  variantId: VARIANT,
};
const variant = {
  id: VARIANT,
  productName: 'TEST-ONLY shirt',
  label: null,
  onHand: 9,
  reserved: 4,
  available: 5,
  version: 3,
} as unknown as StockVariant;
const proof: WorkspaceWriteCapabilities = {
  workspaceId: WORKSPACE,
  memberId: '99999999-9999-4999-8999-999999999999',
  currency: 'INR',
  permissions: ['products.read', 'products.write'],
  canCreateOrder: false,
  canCreateProduct: false,
  canAdjustStock: true,
};

describe('stock adjustment mount utils', () => {
  it('never reuses an opening id', () => {
    expect(createStockAdjustmentOpenId()).not.toBe(createStockAdjustmentOpenId());
  });

  it('tags the loaded variant figures and version for exactly this opening', () => {
    expect(createStockAdjustmentStock(scope, permissions, variant)).toEqual({
      ...scope,
      permissionKey: createStockAdjustmentPermissionKey(permissions),
      version: 3,
      onHand: 9,
      reserved: 4,
      available: 5,
      variantLabel: 'TEST-ONLY shirt · Default variant',
    });
  });

  it('yields no stock when the variant is not loaded or belongs to another opening', () => {
    expect(createStockAdjustmentStock(scope, permissions, undefined)).toBeUndefined();
    expect(
      createStockAdjustmentStock({ ...scope, variantId: 'other' }, permissions, variant)
    ).toBeUndefined();
  });

  it('accepts only a positive proof for the same workspace', () => {
    expect(readStockAdjustmentProof(proof, WORKSPACE)).toBe(proof);
    expect(readStockAdjustmentProof({ ...proof, canAdjustStock: false }, WORKSPACE)).toBeNull();
    expect(readStockAdjustmentProof(proof, '22222222-2222-4222-8222-222222222222')).toBeNull();
    expect(readStockAdjustmentProof(null, WORKSPACE)).toBeNull();
  });

  it('binds the capability to the opening scope and the permission set', () => {
    expect(createStockAdjustmentCapability(scope, permissions)).toEqual({
      ...scope,
      enabled: true,
      permissionKey: createStockAdjustmentPermissionKey(permissions),
    });
  });
});
