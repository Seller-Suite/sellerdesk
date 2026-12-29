import {
  catalogListQuerySchema,
  catalogVariantSchema,
  catalogVariantsQuerySchema,
} from '../../src/orders/catalog';

const id = '47f3c5c9-65e2-4dc7-9f96-ea8ed3dc2392';

describe('catalog read contracts', () => {
  it('bounds query filters and parses a valid page', () => {
    expect(catalogListQuerySchema.parse({ limit: '100', q: ' cotton ', cursor: id })).toEqual({
      limit: 100,
      q: 'cotton',
      cursor: id,
    });
    for (const value of [
      { limit: '0' },
      { limit: '101' },
      { limit: '1.5' },
      { cursor: 'bad' },
      { q: 'x'.repeat(201) },
      { q: 'a\0b' },
      { workspaceId: id },
    ]) {
      expect(catalogListQuerySchema.safeParse(value).success).toBe(false);
    }
    expect(catalogVariantsQuerySchema.safeParse({ productId: id }).success).toBe(true);
  });

  it('rejects costs and inconsistent stock, retaining only exact integer sale prices', () => {
    const dto = {
      id,
      productId: id,
      productName: 'Kurta',
      sku: 'SKU',
      label: null,
      currency: 'INR',
      salePriceMinor: 10001,
      taxBasisPoints: 500,
      onHand: 10,
      reserved: 3,
      available: 7,
      version: 1,
    };
    expect(catalogVariantSchema.parse(dto)).toEqual(dto);
    expect(catalogVariantSchema.safeParse({ ...dto, purchasePriceMinor: 500 }).success).toBe(false);
    expect(catalogVariantSchema.safeParse({ ...dto, available: 10 }).success).toBe(false);
    expect(catalogVariantSchema.safeParse({ ...dto, salePriceMinor: 1.5 }).success).toBe(false);
  });

  it('accepts matching catalog pricing projections and rejects inconsistent or impossible details', () => {
    const dto = {
      id,
      productId: id,
      productName: 'Tea',
      sku: null,
      label: null,
      currency: 'INR',
      salePriceMinor: 71910,
      taxBasisPoints: 0,
      onHand: 8,
      reserved: 2,
      available: 6,
      version: 1,
    };
    const details = {
      regularPriceMinor: 79900,
      discount: { kind: 'percent', basisPoints: 1000 },
      options: [],
    };
    expect(catalogVariantSchema.safeParse({ ...dto, details }).success).toBe(true);
    expect(catalogVariantSchema.safeParse({ ...dto, salePriceMinor: 79900, details }).success).toBe(
      false
    );
    expect(
      catalogVariantSchema.safeParse({
        ...dto,
        details: {
          regularPriceMinor: 79900,
          discount: { kind: 'flat', amountMinor: 80000 },
          options: [],
        },
      }).success
    ).toBe(false);
    expect(
      catalogVariantSchema.safeParse({
        ...dto,
        details: {
          regularPriceMinor: dto.salePriceMinor,
          discount: null,
          options: [],
        },
      }).success
    ).toBe(true);
  });
});
