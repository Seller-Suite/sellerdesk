import type { productVariants, products } from '@repo/database';

import { createProductInputSchema } from '../../../src/modules/productManagement/schema';
import {
  hashProductRequest,
  hashStockAdjustmentRequest,
  isSkuConflict,
  isUuid,
  orderVariantsLikeRequest,
  toPublicAdjustedVariant,
  toPublicProduct,
  toPublicStockAdjustment,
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

describe('hashProductRequest', () => {
  const MEMBER_ID = '33333333-3333-4333-8333-333333333333';
  const parse = (input: unknown) => createProductInputSchema.parse(input);
  const BASE = { name: 'Kurta', variants: [{ salePriceMinor: 100 }] };

  it('is a 64-character lowercase hex digest', () => {
    expect(hashProductRequest(WORKSPACE_ID, MEMBER_ID, parse(BASE))).toMatch(/^[0-9a-f]{64}$/);
  });

  it('ignores key order, id case, surrounding spaces and defaulted fields', () => {
    const reference = hashProductRequest(WORKSPACE_ID, MEMBER_ID, parse(BASE));
    const equivalent = parse({
      variants: [{ taxBasisPoints: 0, salePriceMinor: 100 }],
      name: ' Kurta ',
    });
    expect(
      hashProductRequest(WORKSPACE_ID.toUpperCase(), MEMBER_ID.toUpperCase(), equivalent)
    ).toBe(reference);
  });

  it.each([
    ['name', { ...BASE, name: 'Kurti' }],
    ['description', { ...BASE, description: 'x' }],
    ['category', { ...BASE, category: 'x' }],
    ['price', { name: 'Kurta', variants: [{ salePriceMinor: 101 }] }],
    ['cost', { name: 'Kurta', variants: [{ salePriceMinor: 100, purchasePriceMinor: 1 }] }],
    ['tax', { name: 'Kurta', variants: [{ salePriceMinor: 100, taxBasisPoints: 1 }] }],
    ['label', { name: 'Kurta', variants: [{ salePriceMinor: 100, label: 'M' }] }],
    ['sku', { name: 'Kurta', variants: [{ salePriceMinor: 100, sku: 'A' }] }],
    [
      'variant count',
      { name: 'Kurta', variants: [{ salePriceMinor: 100 }, { salePriceMinor: 100 }] },
    ],
  ])('changes when the %s changes', (_label, input) => {
    const reference = hashProductRequest(WORKSPACE_ID, MEMBER_ID, parse(BASE));
    const other =
      input.variants.length > 1
        ? { ...input, variants: input.variants.map((v, i) => ({ ...v, label: 'L' + i })) }
        : input;
    expect(hashProductRequest(WORKSPACE_ID, MEMBER_ID, parse(other))).not.toBe(reference);
  });

  it('changes with the workspace, the member and the order of variants', () => {
    const reference = hashProductRequest(WORKSPACE_ID, MEMBER_ID, parse(BASE));
    expect(hashProductRequest(MEMBER_ID, MEMBER_ID, parse(BASE))).not.toBe(reference);
    expect(hashProductRequest(WORKSPACE_ID, WORKSPACE_ID, parse(BASE))).not.toBe(reference);
    const forward = parse({
      name: 'K',
      variants: [
        { label: 'a', salePriceMinor: 1 },
        { label: 'b', salePriceMinor: 2 },
      ],
    });
    const backward = parse({
      name: 'K',
      variants: [
        { label: 'b', salePriceMinor: 2 },
        { label: 'a', salePriceMinor: 1 },
      ],
    });
    expect(hashProductRequest(WORKSPACE_ID, MEMBER_ID, forward)).not.toBe(
      hashProductRequest(WORKSPACE_ID, MEMBER_ID, backward)
    );
  });
});

describe('orderVariantsLikeRequest', () => {
  const row = (id: string, label: string | null) =>
    ({ id, label }) as typeof productVariants.$inferSelect;
  const input = createProductInputSchema.parse({
    name: 'K',
    variants: [
      { label: 'XL', salePriceMinor: 1 },
      { label: 'S', salePriceMinor: 1 },
    ],
  });

  it('follows the request order by case-insensitive label and keeps unmatched rows last', () => {
    const rows = [row('c', 'gone'), row('b', 's'), row('a', 'xl')];
    expect(orderVariantsLikeRequest(rows, input).map((variant) => variant.id)).toEqual([
      'a',
      'b',
      'c',
    ]);
    expect(rows.map((variant) => variant.id)).toEqual(['c', 'b', 'a']);
  });

  it('keeps a single unlabeled variant as it is', () => {
    const single = createProductInputSchema.parse({ name: 'K', variants: [{ salePriceMinor: 1 }] });
    expect(orderVariantsLikeRequest([row('a', null)], single).map((v) => v.id)).toEqual(['a']);
  });
});

describe('stock adjustment helpers', () => {
  const MEMBER_ID = '44444444-4444-4444-8444-444444444444';
  const INPUT = { quantity: 5, reason: 'Recount' };
  const HASH_ARGS = [WORKSPACE_ID, MEMBER_ID, VARIANT.id, INPUT] as const;

  it('hashes to 64 hex characters, ignoring id case', () => {
    const hash = hashStockAdjustmentRequest(...HASH_ARGS);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(
      hashStockAdjustmentRequest(
        WORKSPACE_ID.toUpperCase(),
        MEMBER_ID.toUpperCase(),
        VARIANT.id.toUpperCase(),
        INPUT
      )
    ).toBe(hash);
  });

  it('changes with the workspace, member, variant, quantity or reason, and apart from product hashes', () => {
    const hash = hashStockAdjustmentRequest(...HASH_ARGS);
    const other = '55555555-5555-4555-8555-555555555555';
    for (const changed of [
      hashStockAdjustmentRequest(other, MEMBER_ID, VARIANT.id, INPUT),
      hashStockAdjustmentRequest(WORKSPACE_ID, other, VARIANT.id, INPUT),
      hashStockAdjustmentRequest(WORKSPACE_ID, MEMBER_ID, other, INPUT),
      hashStockAdjustmentRequest(WORKSPACE_ID, MEMBER_ID, VARIANT.id, { ...INPUT, quantity: 6 }),
      hashStockAdjustmentRequest(WORKSPACE_ID, MEMBER_ID, VARIANT.id, {
        ...INPUT,
        reason: 'Other',
      }),
    ]) {
      expect(changed).not.toBe(hash);
    }
  });

  it('projects an allowlisted adjustment: no member, no workspace', () => {
    const projected = toPublicStockAdjustment({
      id: '66666666-6666-4666-8666-666666666666',
      workspaceId: WORKSPACE_ID,
      variantId: VARIANT.id,
      orderItemId: null,
      kind: 'adjustment',
      quantity: -2,
      inspected: false,
      reason: 'Damaged',
      createdByMemberId: MEMBER_ID,
      createdAt: NOW,
    });
    expect(projected).toEqual({
      id: '66666666-6666-4666-8666-666666666666',
      variantId: VARIANT.id,
      quantity: -2,
      reason: 'Damaged',
      createdAt: NOW.toISOString(),
    });
  });

  it('projects an allowlisted variant: stock but no prices', () => {
    const projected = toPublicAdjustedVariant({ ...VARIANT, onHand: 9, reserved: 4 });
    expect(Object.keys(projected).sort()).toEqual([
      'id',
      'label',
      'productId',
      'sku',
      'status',
      'stock',
      'updatedAt',
      'version',
    ]);
    expect(projected.stock).toEqual({ onHand: 9, reserved: 4, available: 5 });
    expect(JSON.stringify(projected)).not.toContain('Price');
  });
});
