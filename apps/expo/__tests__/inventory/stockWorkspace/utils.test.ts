import type { StockVariant } from '@/inventory/stockWorkspace/types';
import {
  describeStockRow,
  describeStockSku,
  describeStockVariant,
  filterStockVariants,
  normalizeStockSearch,
  resolveSelectedVariant,
  summarizeLoadedStock,
} from '@/inventory/stockWorkspace/utils';

/** Builds a synthetic variant whose figures obey available = onHand - reserved. */
function makeVariant(id: string, onHand: number, reserved: number, label: string | null = id) {
  return {
    id,
    productId: 'test-product',
    productName: 'TEST-ONLY Product',
    sku: null,
    label,
    currency: 'INR',
    salePriceMinor: 1000,
    taxBasisPoints: 0,
    onHand,
    reserved,
    available: onHand - reserved,
    version: 1,
  } satisfies StockVariant;
}

const inStock = makeVariant('in-stock', 10, 0);
const partlyReserved = makeVariant('partly-reserved', 10, 4);
const soldOut = makeVariant('sold-out', 5, 5);
const empty = makeVariant('empty', 0, 0, null);
const all = [inStock, partlyReserved, soldOut, empty];

describe('normalizeStockSearch', () => {
  it('trims and accepts literal text', () => {
    expect(normalizeStockSearch('  TEST%_  ')).toEqual({ value: 'TEST%_', valid: true });
  });

  it('rejects NUL characters and over-long text', () => {
    expect(normalizeStockSearch('a\0b').valid).toBe(false);
    expect(normalizeStockSearch('x'.repeat(200)).valid).toBe(true);
    expect(normalizeStockSearch('x'.repeat(201)).valid).toBe(false);
  });
});

describe('filterStockVariants', () => {
  it('filters only by server-supplied counts', () => {
    expect(filterStockVariants(all, 'all')).toEqual(all);
    expect(filterStockVariants(all, 'outOfStock').map((v) => v.id)).toEqual(['sold-out', 'empty']);
    expect(filterStockVariants(all, 'reserved').map((v) => v.id)).toEqual([
      'partly-reserved',
      'sold-out',
    ]);
  });
});

describe('summarizeLoadedStock', () => {
  it('counts variants without summing units', () => {
    expect(summarizeLoadedStock(all)).toEqual({
      loadedVariants: 4,
      outOfStockVariants: 2,
      reservedVariants: 2,
    });
    expect(summarizeLoadedStock([])).toEqual({
      loadedVariants: 0,
      outOfStockVariants: 0,
      reservedVariants: 0,
    });
  });
});

describe('resolveSelectedVariant', () => {
  it('returns the current row for the id and nothing for a stale or missing id', () => {
    expect(resolveSelectedVariant(all, 'sold-out')).toBe(soldOut);
    expect(resolveSelectedVariant(all, 'gone')).toBeUndefined();
    expect(resolveSelectedVariant(all, undefined)).toBeUndefined();
  });
});

describe('row descriptions', () => {
  it('uses a truthful default label and speaks every figure', () => {
    expect(describeStockVariant(empty)).toBe('Default variant');
    expect(describeStockRow(partlyReserved)).toBe(
      'TEST-ONLY Product, partly-reserved. On hand 10, reserved 4, available 6, No SKU'
    );
  });

  it('appends the real SKU after the stock counts when present', () => {
    const withSku = { ...partlyReserved, sku: 'TEST-SKU-001' };
    expect(describeStockSku(withSku)).toBe('SKU: TEST-SKU-001');
    expect(describeStockRow(withSku)).toBe(
      'TEST-ONLY Product, partly-reserved. On hand 10, reserved 4, available 6, SKU: TEST-SKU-001'
    );
  });

  it('says No SKU when the SKU is missing or empty', () => {
    expect(describeStockSku(partlyReserved)).toBe('No SKU');
    expect(describeStockSku({ ...partlyReserved, sku: '' })).toBe('No SKU');
    expect(describeStockRow({ ...partlyReserved, sku: '' })).toMatch(/available 6, No SKU$/);
  });
});
