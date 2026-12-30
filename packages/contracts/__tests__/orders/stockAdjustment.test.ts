import {
  adjustStockInputSchema,
  adjustStockResponseSchema,
  adjustStockScopeSchema,
  MAX_MINOR_UNITS,
} from '../../src';

const variantId = 'a69fe78d-94fe-4d1f-a6aa-e04712433bd8';
const productId = '276f26f0-e51a-4412-933e-d2af547ed224';
const workspaceId = '264442ff-4708-4ce5-84f6-999c19cc06d8';
const movementId = '27c192dc-2546-4504-a680-8773a763bfd4';
const createdAt = '2026-12-30T00:00:00.000Z';
const input = { quantity: -5, reason: 'Stocktake correction' };
const result = {
  adjustment: { id: movementId, variantId, ...input, createdAt },
  variant: {
    id: variantId,
    productId,
    sku: 'TEST-ONLY-SKU',
    label: null,
    status: 'active',
    stock: { onHand: 15, reserved: 4, available: 11 },
    version: 2,
    updatedAt: createdAt,
  },
};

describe('stock adjustment shared validation', () => {
  it.each([MAX_MINOR_UNITS, -MAX_MINOR_UNITS, 1, -1])(
    'accepts signed quantity %i and trims reason',
    (quantity) => {
      expect(adjustStockInputSchema.parse({ quantity, reason: '  Recount  ' })).toEqual({
        quantity,
        reason: 'Recount',
      });
    }
  );

  it.each([
    { ...input, quantity: 0 },
    { ...input, quantity: 1.5 },
    { ...input, quantity: MAX_MINOR_UNITS + 1 },
    { ...input, quantity: -MAX_MINOR_UNITS - 1 },
    { ...input, quantity: '5' },
    { ...input, reason: '' },
    { ...input, reason: '  ' },
    { ...input, reason: 'line\nnext' },
    { ...input, reason: 'test@example.test' },
    { ...input, reason: '01234 56789' },
    { ...input, reason: 'q'.repeat(201) },
    { quantity: 1 },
    { ...input, workspaceId },
    { ...input, variantId },
    { ...input, kind: 'adjustment' },
    { ...input, onHand: 12 },
  ])('rejects malformed or unsafe body %#', (value) => {
    expect(adjustStockInputSchema.safeParse(value).success).toBe(false);
  });

  it('accepts exactly the scoped UUIDs', () => {
    expect(adjustStockScopeSchema.parse({ workspaceId, variantId })).toEqual({
      workspaceId,
      variantId,
    });
    expect(adjustStockScopeSchema.safeParse({ workspaceId: 'invalid', variantId }).success).toBe(
      false
    );
    expect(
      adjustStockScopeSchema.safeParse({ workspaceId, variantId, memberId: movementId }).success
    ).toBe(false);
  });

  it('accepts an authoritative result and a later archived replay without deriving counts', () => {
    expect(adjustStockResponseSchema.parse(result)).toEqual(result);
    const later = {
      ...result,
      variant: {
        ...result.variant,
        status: 'archived',
        stock: { onHand: 120, reserved: 59, available: 61 },
        version: 10,
      },
    };
    expect(adjustStockResponseSchema.parse(later)).toEqual(later);
  });

  it.each([
    { ...result, memberId: movementId },
    { ...result, adjustment: { ...result.adjustment, memberId: movementId } },
    { ...result, adjustment: { ...result.adjustment, reason: ' test ' } },
    { ...result, adjustment: { ...result.adjustment, reason: 'test@example.test' } },
    { ...result, adjustment: { ...result.adjustment, createdAt: 'invalid' } },
    { ...result, adjustment: { ...result.adjustment, variantId: productId } },
    { ...result, variant: { ...result.variant, purchasePriceMinor: 50 } },
    { ...result, variant: { ...result.variant, stock: { ...result.variant.stock, workspaceId } } },
    { ...result, variant: { ...result.variant, stock: { onHand: 4, reserved: 5, available: 0 } } },
    { ...result, variant: { ...result.variant, stock: { onHand: 5, reserved: 2, available: 4 } } },
    { ...result, variant: { ...result.variant, stock: { onHand: -1, reserved: 0, available: 0 } } },
    { ...result, variant: { ...result.variant, version: 0 } },
    { ...result, variant: { ...result.variant, status: 'unknown' } },
  ])('fails closed on invalid or private response %#', (value) => {
    expect(adjustStockResponseSchema.safeParse(value).success).toBe(false);
  });
});
