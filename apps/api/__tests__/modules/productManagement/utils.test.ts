import type { productVariants, products } from '@repo/database';

import {
  isSkuConflict,
  isUuid,
  toPublicProduct,
} from '../../../src/modules/productManagement/utils';

const NOW = new Date('2026-01-02T03:04:05.678Z');
const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';

const PRODUCT: typeof products.$inferSelect = {
  id: '22222222-2222-4222-8222-222222222222',
  workspaceId: WORKSPACE_ID,
  name: 'Kurta',
  description: null,
  category: 'Apparel',
  status: 'active',
  version: 1,
  createdAt: NOW,
  updatedAt: NOW,
};

const VARIANT: typeof productVariants.$inferSelect = {
  id: '33333333-3333-4333-8333-333333333333',
  workspaceId: WORKSPACE_ID,
  productId: PRODUCT.id,
  sku: 'SKU-1',
  label: 'M',
  salePriceMinor: 1000,
  purchasePriceMinor: 400,
  taxBasisPoints: 500,
  status: 'active',
  onHand: 0,
  reserved: 0,
  version: 1,
  createdAt: NOW,
  updatedAt: NOW,
};

describe('toPublicProduct', () => {
  it('projects an allowlist: no cost price, no workspace id', () => {
    const projected = toPublicProduct(PRODUCT, [VARIANT], 'INR');
    const serialized = JSON.stringify(projected);
    expect(serialized).not.toContain('purchasePrice');
    expect(serialized).not.toContain('400');
    expect(serialized).not.toContain(WORKSPACE_ID);
    expect(serialized).not.toContain('workspaceId');
    expect(projected.currency).toBe('INR');
    expect(projected.variants[0]).toEqual({
      id: VARIANT.id,
      productId: PRODUCT.id,
      sku: 'SKU-1',
      label: 'M',
      salePriceMinor: 1000,
      taxBasisPoints: 500,
      status: 'active',
      stock: { onHand: 0, reserved: 0, available: 0 },
      version: 1,
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
    });
  });
});

describe('isSkuConflict', () => {
  it('matches only the per-workspace SKU unique index, direct or wrapped', () => {
    const violation = { code: '23505', constraint_name: 'product_variants_idx_0' };
    expect(isSkuConflict(violation)).toBe(true);
    expect(isSkuConflict(new Error('wrapped', { cause: violation }))).toBe(true);
    expect(isSkuConflict({ code: '23505', constraint_name: 'products_pkey' })).toBe(false);
    expect(isSkuConflict({ code: '23514', constraint_name: 'product_variants_idx_0' })).toBe(false);
    expect(isSkuConflict(null)).toBe(false);
    expect(isSkuConflict(new Error('plain'))).toBe(false);
  });
});

describe('isUuid', () => {
  it('accepts a UUID and refuses anything else', () => {
    expect(isUuid(WORKSPACE_ID)).toBe(true);
    expect(isUuid('not-a-uuid')).toBe(false);
    expect(isUuid('')).toBe(false);
    expect(isUuid(undefined)).toBe(false);
  });
});
