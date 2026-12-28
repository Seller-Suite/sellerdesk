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
});
