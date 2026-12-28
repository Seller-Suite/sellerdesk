import { MAX_MINOR_UNITS } from '@repo/contracts';

import { PRODUCT_VARIANTS_MAX } from '../../../src/modules/productManagement/constants';
import {
  adjustStockInputSchema,
  createProductInputSchema,
} from '../../../src/modules/productManagement/schema';

const VARIANT = { label: 'M', sku: 'SKU-1', salePriceMinor: 1000 };

/** A valid single-variant body with overrides. */
function body(overrides: Record<string, unknown> = {}) {
  return { name: 'Kurta', variants: [VARIANT], ...overrides };
}

/** Returns the dotted paths of every issue the schema reports for a body. */
function issuePaths(input: unknown) {
  const result = createProductInputSchema.safeParse(input);
  return result.success ? [] : result.error.issues.map((issue) => issue.path.join('.'));
}

describe('createProductInputSchema', () => {
  it('accepts the minimum, trims text and defaults tax to zero', () => {
    const result = createProductInputSchema.parse({
      name: '  Kurta  ',
      variants: [{ salePriceMinor: 0 }],
    });
    expect(result).toEqual({
      name: 'Kurta',
      variants: [{ salePriceMinor: 0, taxBasisPoints: 0 }],
    });
  });

  it('keeps line breaks in a description but not in a name', () => {
    expect(createProductInputSchema.safeParse(body({ description: 'a\nb\tc' })).success).toBe(true);
    expect(issuePaths(body({ name: 'a\nb' }))).toContain('name');
    expect(issuePaths(body({ description: 'a\u0000b' }))).toContain('description');
  });

  it.each(['workspaceId', 'currency', 'status', 'id', 'version', 'onHand', 'reserved'])(
    'rejects the server-owned product field %s',
    (key) => {
      expect(issuePaths(body({ [key]: 'x' }))).toEqual(['']);
    }
  );

  it.each(['currency', 'status', 'onHand', 'reserved', 'id', 'productId', 'workspaceId', 'stock'])(
    'rejects the server-owned variant field %s',
    (key) => {
      expect(issuePaths(body({ variants: [{ ...VARIANT, [key]: 1 }] }))).toEqual(['variants.0']);
    }
  );

  it.each([
    ['a float price', 10.5],
    ['a negative price', -1],
    ['a string price', '1000'],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['a price above the integer range', MAX_MINOR_UNITS + 1],
  ])('rejects %s as the sale price', (_label, salePriceMinor) => {
    expect(issuePaths(body({ variants: [{ ...VARIANT, salePriceMinor }] }))).toContain(
      'variants.0.salePriceMinor'
    );
  });

  it('rejects an invalid cost price and tax rate', () => {
    expect(issuePaths(body({ variants: [{ ...VARIANT, purchasePriceMinor: 1.5 }] }))).toContain(
      'variants.0.purchasePriceMinor'
    );
    expect(issuePaths(body({ variants: [{ ...VARIANT, taxBasisPoints: 10_001 }] }))).toContain(
      'variants.0.taxBasisPoints'
    );
    expect(issuePaths(body({ variants: [{ ...VARIANT, taxBasisPoints: -1 }] }))).toContain(
      'variants.0.taxBasisPoints'
    );
  });

  it('requires a name and a bounded, non-empty variant list', () => {
    expect(issuePaths(body({ name: '   ' }))).toContain('name');
    expect(issuePaths(body({ name: 'x'.repeat(201) }))).toContain('name');
    expect(issuePaths(body({ variants: [] }))).toContain('variants');
    const tooMany = Array.from({ length: PRODUCT_VARIANTS_MAX + 1 }, (_, index) => ({
      label: `V${index}`,
      salePriceMinor: 1,
    }));
    expect(issuePaths(body({ variants: tooMany }))).toContain('variants');
  });

  it('rejects an over-long SKU, label, category and description', () => {
    expect(issuePaths(body({ variants: [{ ...VARIANT, sku: 'x'.repeat(65) }] }))).toContain(
      'variants.0.sku'
    );
    expect(issuePaths(body({ variants: [{ ...VARIANT, label: 'x'.repeat(201) }] }))).toContain(
      'variants.0.label'
    );
    expect(issuePaths(body({ category: 'x'.repeat(101) }))).toContain('category');
    expect(issuePaths(body({ description: 'x'.repeat(2001) }))).toContain('description');
  });

  it('rejects a duplicate SKU in one request', () => {
    const variants = [
      { label: 'M', sku: 'SAME', salePriceMinor: 1 },
      { label: 'L', sku: 'SAME', salePriceMinor: 1 },
    ];
    expect(issuePaths(body({ variants }))).toEqual(['variants.1.sku']);
  });

  it('needs unique labels once a product has more than one variant', () => {
    expect(
      issuePaths(body({ variants: [{ salePriceMinor: 1 }, { label: 'L', salePriceMinor: 1 }] }))
    ).toEqual(['variants.0.label']);
    expect(
      issuePaths(
        body({
          variants: [
            { label: 'Blue', salePriceMinor: 1 },
            { label: 'BLUE', salePriceMinor: 1 },
          ],
        })
      )
    ).toEqual(['variants.1.label']);
    expect(
      createProductInputSchema.safeParse(body({ variants: [{ salePriceMinor: 1 }] })).success
    ).toBe(true);
  });

  it('rejects non-object bodies', () => {
    for (const input of [null, undefined, 'x', 1, [], [body()]]) {
      expect(createProductInputSchema.safeParse(input).success).toBe(false);
    }
  });
});

describe('adjustStockInputSchema', () => {
  const VALID = { quantity: 5, reason: 'Recount after stocktake' };

  /** Returns the dotted paths of every issue the schema reports for a body. */
  function adjustIssuePaths(input: unknown) {
    const result = adjustStockInputSchema.safeParse(input);
    return result.success ? [] : result.error.issues.map((issue) => issue.path.join('.'));
  }

  it('accepts signed whole quantities within the stored bounds and trims the reason', () => {
    expect(adjustStockInputSchema.parse({ quantity: -3, reason: '  Damaged  ' })).toEqual({
      quantity: -3,
      reason: 'Damaged',
    });
    expect(adjustStockInputSchema.safeParse({ ...VALID, quantity: MAX_MINOR_UNITS }).success).toBe(
      true
    );
    expect(adjustStockInputSchema.safeParse({ ...VALID, quantity: -MAX_MINOR_UNITS }).success).toBe(
      true
    );
    expect(adjustStockInputSchema.safeParse({ ...VALID, reason: 'r'.repeat(200) }).success).toBe(
      true
    );
    expect(
      adjustStockInputSchema.safeParse({ ...VALID, reason: 'Box 12 of 40, bay 3' }).success
    ).toBe(true);
  });

  it.each([
    ['zero', { ...VALID, quantity: 0 }, 'quantity'],
    ['a fraction', { ...VALID, quantity: 1.5 }, 'quantity'],
    ['a string', { ...VALID, quantity: '5' }, 'quantity'],
    ['over the maximum', { ...VALID, quantity: MAX_MINOR_UNITS + 1 }, 'quantity'],
    ['under the minimum', { ...VALID, quantity: -MAX_MINOR_UNITS - 1 }, 'quantity'],
    ['a blank reason', { ...VALID, reason: '   ' }, 'reason'],
    ['a missing reason', { quantity: 1 }, 'reason'],
    ['an over-long reason', { ...VALID, reason: 'r'.repeat(201) }, 'reason'],
    ['a control character', { ...VALID, reason: 'a\nb' }, 'reason'],
    ['an email address', { ...VALID, reason: 'sent to buyer@example.test' }, 'reason'],
    ['a phone number', { ...VALID, reason: 'rang +1 202 555 0100' }, 'reason'],
    ['a ten-digit run', { ...VALID, reason: '2025550100' }, 'reason'],
    ['a customer id', { ...VALID, customerId: 'x' }, ''],
    ['a workspace id', { ...VALID, workspaceId: 'x' }, ''],
  ])('rejects %s', (_name, input, path) => {
    expect(adjustIssuePaths(input)).toContain(path);
  });

  it('rejects non-object bodies', () => {
    for (const input of [null, undefined, 'x', 1, [], [VALID]]) {
      expect(adjustStockInputSchema.safeParse(input).success).toBe(false);
    }
  });
});
