import {
  calculateCatalogSalePrice,
  catalogDiscountSchema,
  catalogOptionInputSchema,
  normalizeCatalogOption,
} from '../../src/orders/catalogOptions';
import { MAX_MINOR_UNITS } from '../../src/orders/constants';

describe('catalog option identity and pricing', () => {
  it('normalizes Unicode compatibility forms, case and repeated spaces without limiting store types', () => {
    expect(normalizeCatalogOption(' Ｐａｃｋ   Size ')).toBe('pack size');
    expect(normalizeCatalogOption('കടലാസ്')).toBe('കടലാസ്');
    expect(catalogOptionInputSchema.safeParse({ name: 'Flavor', value: 'മാമ്പഴം' }).success).toBe(
      true
    );
    for (const name of ['', ' ', 'a\nb', 'a\0b', 'x'.repeat(81), '\ufb03'.repeat(30)]) {
      expect(catalogOptionInputSchema.safeParse({ name, value: '1 L' }).success).toBe(false);
    }
  });

  it('uses integer minor units and rounds percentage discount half up', () => {
    expect(calculateCatalogSalePrice(79900, { kind: 'percent', basisPoints: 1000 })).toBe(71910);
    expect(calculateCatalogSalePrice(79900, { kind: 'flat', amountMinor: 10000 })).toBe(69900);
    expect(calculateCatalogSalePrice(1, { kind: 'percent', basisPoints: 5000 })).toBe(0);
    expect(
      calculateCatalogSalePrice(MAX_MINOR_UNITS, { kind: 'percent', basisPoints: 10000 })
    ).toBe(0);
    expect(calculateCatalogSalePrice(MAX_MINOR_UNITS)).toBe(MAX_MINOR_UNITS);
    expect(() => calculateCatalogSalePrice(99, { kind: 'flat', amountMinor: 100 })).toThrow(
      RangeError
    );
    expect(() => calculateCatalogSalePrice(-1)).toThrow();
    expect(catalogDiscountSchema.safeParse({ kind: 'percent', basisPoints: 10001 }).success).toBe(
      false
    );
    expect(catalogDiscountSchema.safeParse({ kind: 'flat', amountMinor: 1.25 }).success).toBe(
      false
    );
  });
});
