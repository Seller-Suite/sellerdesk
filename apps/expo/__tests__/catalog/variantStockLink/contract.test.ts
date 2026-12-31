import { catalogVariantsPageSchema, stockHistoryQuerySchema } from '@repo/contracts';

import { VARIANT_STOCK_LINK_ENABLED } from '@/catalog/variantStockLink/constants';
import { toVariantStockTarget } from '@/catalog/variantStockLink/utils';

const VARIANT = '44444444-4444-4444-8444-444444444444';
const PRODUCT = '33333333-3333-4333-8333-333333333333';

const catalogPage = {
  items: [
    {
      id: VARIANT,
      productId: PRODUCT,
      productName: 'TEST-ONLY shirt',
      label: 'TEST-ONLY Blue',
      sku: 'TEST-SKU',
      currency: 'INR',
      salePriceMinor: 12000,
      taxBasisPoints: 0,
      onHand: 9,
      reserved: 4,
      available: 5,
      version: 1,
    },
  ],
  cursor: null,
};

describe('catalog variant → stock-history contract', () => {
  it('keeps the staged route gate hard false', () => {
    expect(VARIANT_STOCK_LINK_ENABLED).toBe(false);
  });

  it('feeds the typed catalog row id straight into the typed history query', () => {
    const [row] = catalogVariantsPageSchema.parse(catalogPage).items;
    const query = stockHistoryQuerySchema.parse({ variantId: toVariantStockTarget(row!).id });
    expect(query.variantId).toBe(VARIANT);
    expect(query.limit).toBeGreaterThan(0);
  });

  it('accepts no name, SKU or search text, so none can travel in the history query', () => {
    for (const extra of [
      { q: 'TEST-SKU' },
      { sku: 'TEST-SKU' },
      { productName: 'TEST-ONLY shirt' },
    ])
      expect(stockHistoryQuerySchema.safeParse({ variantId: VARIANT, ...extra }).success).toBe(
        false
      );
  });

  it('rejects a non-UUID variant id rather than forwarding it', () => {
    expect(stockHistoryQuerySchema.safeParse({ variantId: 'TEST-SKU' }).success).toBe(false);
  });
});
