import {
  MAX_MINOR_UNITS,
  PRODUCT_VARIANTS_MAX,
  createProductInputSchema,
  labelForVariant,
  salePriceForVariant,
  createProductResponseSchema,
} from '../../src';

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

const structured = {
  regularPriceMinor: 100,
  discount: { kind: 'flat', amountMinor: 10 },
  options: [
    { name: 'Color', value: 'Blue' },
    { name: 'Size', value: 'S' },
  ],
};
const second = {
  regularPriceMinor: 100,
  options: [
    { name: 'Size', value: 'L' },
    { name: 'Color', value: 'Blue' },
  ],
};

describe('structured variants', () => {
  it('derives sorted labels and validates both current and legacy prices', () => {
    const parsed = createProductInputSchema.parse(body({ variants: [structured, second] }));
    expect(labelForVariant(parsed.variants[0]!)).toBe('Color: Blue / Size: S');
    expect(salePriceForVariant(parsed.variants[0]!)).toBe(90);
    expect(salePriceForVariant(parsed.variants[1]!)).toBe(100);
    expect(salePriceForVariant(createProductInputSchema.parse(body()).variants[0]!)).toBe(1000);
  });
  it('rejects invalid structured requests', () => {
    for (const variants of [
      [{}],
      [{ regularPriceMinor: 10, salePriceMinor: 9 }],
      [{ regularPriceMinor: 10, discount: { kind: 'flat', amountMinor: 11 } }],
      [{ salePriceMinor: 10, discount: { kind: 'flat', amountMinor: 1 } }],
      [structured, { ...second, options: [{ name: 'Color', value: 'Red' }] }],
      [structured, { salePriceMinor: 100, label: 'Legacy' }],
      [structured, { ...structured, label: 'Other' }],
      [
        {
          ...structured,
          options: [
            { name: 'Color', value: 'Blue' },
            { name: ' color ', value: 'Red' },
          ],
        },
      ],
      [
        {
          regularPriceMinor: 100,
          options: [
            { name: 'a'.repeat(80), value: 'b'.repeat(100) },
            { name: 'c'.repeat(80), value: 'd'.repeat(100) },
          ],
        },
      ],
    ]) {
      expect(createProductInputSchema.safeParse(body({ variants })).success).toBe(false);
    }
  });
});

const ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';
const VARIANT_ID = '33333333-3333-4333-8333-333333333333';
const DATE = '2026-12-30T10:00:00.000Z';
const createdVariant = {
  id: VARIANT_ID,
  productId: ID,
  sku: null,
  label: null,
  salePriceMinor: 90,
  taxBasisPoints: 0,
  status: 'active',
  stock: { onHand: 5, reserved: 1, available: 4 },
  version: 1,
  createdAt: DATE,
  updatedAt: DATE,
};
const product = {
  id: ID,
  name: 'Kurta',
  description: null,
  category: null,
  status: 'active',
  currency: 'INR',
  version: 1,
  createdAt: DATE,
  updatedAt: DATE,
  variants: [createdVariant],
};
const details = {
  regularPriceMinor: 100,
  discount: { kind: 'flat', amountMinor: 10 },
  options: [],
};

describe('public create/replay response', () => {
  it('accepts legacy, enriched and replayed state without altering authoritative data', () => {
    expect(createProductResponseSchema.parse({ product })).toEqual({ product });
    const enriched = { ...product, status: 'archived', variants: [{ ...createdVariant, details }] };
    expect(createProductResponseSchema.parse({ product: enriched })).toEqual({ product: enriched });
    const noDiscount = {
      ...createdVariant,
      salePriceMinor: 100,
      details: { ...details, discount: null },
    };
    expect(
      createProductResponseSchema.safeParse({ product: { ...product, variants: [noDiscount] } })
        .success
    ).toBe(true);
  });
  it.each([
    { ...product, name: ' ' },
    { ...product, createdAt: '2026-12-30' },
    { ...product, workspaceId: ID },
    { ...product, variants: [{ ...createdVariant, productId: OTHER_ID }] },
    { ...product, variants: [createdVariant, createdVariant] },
    { ...product, variants: [{ ...createdVariant, purchasePriceMinor: 90 }] },
    {
      ...product,
      variants: [{ ...createdVariant, stock: { onHand: 1, reserved: 2, available: 0 } }],
    },
    {
      ...product,
      variants: [{ ...createdVariant, stock: { onHand: 5, reserved: 1, available: 5 } }],
    },
    { ...product, variants: [{ ...createdVariant, salePriceMinor: 95, details }] },
    {
      ...product,
      variants: [
        {
          ...createdVariant,
          details: { ...details, discount: { kind: 'flat', amountMinor: 101 } },
        },
      ],
    },
  ])('rejects malformed private projection %j', (invalid) => {
    expect(createProductResponseSchema.safeParse({ product: invalid }).success).toBe(false);
  });
});
