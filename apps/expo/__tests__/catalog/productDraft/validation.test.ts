import { createProductInputSchema, PRODUCT_VARIANTS_MAX, MAX_MINOR_UNITS } from '@repo/contracts';

import { resolveVariants } from '@/catalog/productDraft/combinations';
import { createEmptyProductDraft, productDraftReducer } from '@/catalog/productDraft/draftModel';
import type { ProductDraft, VariantRowFields } from '@/catalog/productDraft/types';
import { ISSUE_TARGETS } from '@/catalog/productDraft/utils';
import { evaluateProductDraft } from '@/catalog/productDraft/validation';

import { applyDraftActions, draftWithOptions, namedDraft } from '../../utils/productDraftTestUtils';

/** Sets entered fields on a row of the draft. */
function withRow(draft: ProductDraft, rowKey: string, patch: Partial<VariantRowFields>) {
  return productDraftReducer(draft, { type: 'setRowFields', rowKey, patch });
}

/** A named simple product with a valid price. */
function simpleDraft(patch: Partial<VariantRowFields> = {}) {
  return withRow(namedDraft(createEmptyProductDraft()), '', { regularPrice: '499', ...patch });
}

/** Lists the field each issue points at, in the order the validator reports them. */
function targetsOf(draft: ProductDraft) {
  return evaluateProductDraft(draft).issues.map((issue) => issue.target);
}

describe('evaluateProductDraft request body', () => {
  it('builds a strict simple-product body with only allowed fields', () => {
    const { issues, body } = evaluateProductDraft(simpleDraft());
    expect(issues).toEqual([]);
    expect(body).toEqual({ name: 'TEST-ONLY Product', variants: [{ regularPriceMinor: 49900 }] });
    expect(Object.keys(body!.variants[0]!)).toEqual(['regularPriceMinor']);
    expect(createProductInputSchema.safeParse(body).success).toBe(true);
  });

  it('adds trimmed description, category, SKU and a discount only when entered', () => {
    let draft = applyDraftActions([
      { type: 'setProductField', field: 'name', value: '  TEST-ONLY Tee  ' },
      { type: 'setProductField', field: 'description', value: ' Soft\ncotton ' },
      { type: 'setProductField', field: 'category', value: ' Shirts ' },
    ]);
    draft = withRow(draft, '', {
      sku: ' TEST-TEE ',
      regularPrice: ' 199.99 ',
      discountKind: 'percent',
      discountValue: '10',
    });
    expect(evaluateProductDraft(draft).body).toEqual({
      name: 'TEST-ONLY Tee',
      description: 'Soft\ncotton',
      category: 'Shirts',
      variants: [
        {
          sku: 'TEST-TEE',
          regularPriceMinor: 19999,
          discount: { kind: 'percent', basisPoints: 1000 },
        },
      ],
    });
  });

  it('sends a flat discount in minor units', () => {
    const { body } = evaluateProductDraft(
      simpleDraft({ discountKind: 'flat', discountValue: '50.50' })
    );
    expect(body!.variants[0]!.discount).toEqual({ kind: 'flat', amountMinor: 5050 });
  });

  it('builds structured variants with option names and values and no label, stock, tax or ids', () => {
    let draft = namedDraft(
      draftWithOptions([
        { name: 'Size', values: ['S', 'M'] },
        { name: 'Color', values: ['Red'] },
      ])
    );
    for (const row of resolveVariants(draft).rows) {
      draft = withRow(draft, row.key, { regularPrice: '100' });
    }
    const { issues, body } = evaluateProductDraft(draft);
    expect(issues).toEqual([]);
    expect(body!.variants).toEqual([
      {
        regularPriceMinor: 10000,
        options: [
          { name: 'Size', value: 'S' },
          { name: 'Color', value: 'Red' },
        ],
      },
      {
        regularPriceMinor: 10000,
        options: [
          { name: 'Size', value: 'M' },
          { name: 'Color', value: 'Red' },
        ],
      },
    ]);
    expect(createProductInputSchema.safeParse(body).success).toBe(true);
    const serialized = JSON.stringify(body);
    for (const forbidden of [
      'label',
      'stock',
      'tax',
      'purchase',
      'salePrice',
      'currency',
      '"id"',
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it('produces a server-accepted request at the published variant and minor-unit limits', () => {
    let draft = namedDraft(
      draftWithOptions([
        {
          name: 'Size',
          values: Array.from({ length: PRODUCT_VARIANTS_MAX }, (_, index) => `Size ${index}`),
        },
      ])
    );
    const rows = resolveVariants(draft).rows;
    expect(rows).toHaveLength(PRODUCT_VARIANTS_MAX);
    for (const [index, row] of rows.entries()) {
      draft = withRow(draft, row.key, {
        sku: `TEST-${index}`,
        regularPrice: (MAX_MINOR_UNITS / 100).toFixed(2),
        discountKind: 'percent',
        discountValue: '100',
      });
    }
    const result = evaluateProductDraft(draft);
    expect(result.issues).toEqual([]);
    const parsed = createProductInputSchema.safeParse(result.body);
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.variants).toHaveLength(PRODUCT_VARIANTS_MAX);
    expect(result.body!.variants[0]).toMatchObject({
      regularPriceMinor: MAX_MINOR_UNITS,
      discount: { kind: 'percent', basisPoints: 10000 },
    });
    expect(result.body!.variants[0]).not.toHaveProperty('taxBasisPoints');
  });

  it('restores the exact request order after removing and restoring an option or value', () => {
    let draft = namedDraft(
      draftWithOptions([
        { name: 'Size', values: ['S', 'M'] },
        { name: 'Color', values: ['Red', 'Blue'] },
      ])
    );
    for (const [index, row] of resolveVariants(draft).rows.entries()) {
      draft = withRow(draft, row.key, { regularPrice: `${100 + index}`, sku: `TEST-${index}` });
    }
    const before = evaluateProductDraft(draft).body;
    expect(createProductInputSchema.safeParse(before).success).toBe(true);
    const option = draft.options[0]!;
    const valueId = option.values[0]!.id;
    const restored = applyDraftActions(
      [
        { type: 'removeValue', optionId: option.id, valueId },
        { type: 'restoreValue', optionId: option.id, valueId },
        { type: 'removeOption', optionId: option.id },
        { type: 'restoreOption', optionId: option.id },
      ],
      draft
    );
    expect(evaluateProductDraft(restored).body).toEqual(before);
  });

  it('gives no body when anything is wrong', () => {
    expect(evaluateProductDraft(createEmptyProductDraft()).body).toBeUndefined();
  });
});

describe('product field issues', () => {
  it('asks for a name later and rejects bad text immediately', () => {
    const missing = evaluateProductDraft(
      withRow(createEmptyProductDraft(), '', { regularPrice: '1' })
    );
    expect(missing.issues).toEqual([
      { target: 'product.name', message: 'Enter a product name.', immediate: false },
    ]);

    for (const [field, value, expected] of [
      ['name', 'x'.repeat(201), 'product.name'],
      ['name', 'Bad\u0007', 'product.name'],
      ['description', 'x'.repeat(2001), 'product.description'],
      ['description', 'Bad\u0007', 'product.description'],
      ['category', 'x'.repeat(101), 'product.category'],
      ['category', 'Line\nbreak', 'product.category'],
    ] as const) {
      let draft = simpleDraft();
      draft = productDraftReducer(draft, { type: 'setProductField', field, value });
      const issue = evaluateProductDraft(draft).issues.find((item) => item.target === expected);
      expect(issue).toMatchObject({ immediate: true });
    }
  });

  it('treats a blank description or category as not provided', () => {
    const draft = applyDraftActions(
      [
        { type: 'setProductField', field: 'description', value: '   ' },
        { type: 'setProductField', field: 'category', value: ' ' },
      ],
      simpleDraft()
    );
    expect(evaluateProductDraft(draft).body).toEqual({
      name: 'TEST-ONLY Product',
      variants: [{ regularPriceMinor: 49900 }],
    });
  });
});

describe('price, discount and SKU issues', () => {
  it('requires a price and rejects a malformed or out-of-range one', () => {
    expect(
      evaluateProductDraft(withRow(namedDraft(createEmptyProductDraft()), '', {})).issues
    ).toEqual([{ target: 'row..regularPrice', message: 'Enter a price.', immediate: false }]);
    for (const price of ['abc', '-5', '1.234', '99999999999']) {
      const issue = evaluateProductDraft(simpleDraft({ regularPrice: price })).issues[0];
      expect(issue).toMatchObject({ target: 'row..regularPrice', immediate: true });
    }
  });

  it('validates discount entries', () => {
    expect(
      evaluateProductDraft(simpleDraft({ discountKind: 'flat', discountValue: ' ' })).issues
    ).toEqual([
      {
        target: 'row..discount',
        message: 'Enter a discount or choose no discount.',
        immediate: false,
      },
    ]);
    expect(
      evaluateProductDraft(simpleDraft({ discountKind: 'flat', discountValue: 'x' })).issues[0]
    ).toMatchObject({ message: 'Enter a discount amount such as 50 or 50.50.', immediate: true });
    expect(
      evaluateProductDraft(simpleDraft({ discountKind: 'percent', discountValue: '101' })).issues[0]
    ).toMatchObject({
      message: 'Enter a percentage from 0 to 100, such as 12.5.',
      immediate: true,
    });
    expect(
      evaluateProductDraft(simpleDraft({ discountKind: 'flat', discountValue: '500' })).issues[0]
    ).toMatchObject({ message: 'The discount cannot exceed the price.', immediate: true });
  });

  it('allows a full percentage discount and ignores a stale discount value when none is chosen', () => {
    expect(
      evaluateProductDraft(simpleDraft({ discountKind: 'percent', discountValue: '100' })).body!
        .variants[0]!.discount
    ).toEqual({ kind: 'percent', basisPoints: 10000 });
    expect(
      evaluateProductDraft(simpleDraft({ discountKind: 'none', discountValue: 'junk' })).body!
        .variants[0]
    ).toEqual({ regularPriceMinor: 49900 });
  });

  it('does not judge a discount against a price that is itself invalid', () => {
    const issues = evaluateProductDraft(
      simpleDraft({ regularPrice: 'abc', discountKind: 'flat', discountValue: '5' })
    ).issues;
    expect(issues.map((issue) => issue.target)).toEqual(['row..regularPrice']);
  });

  it('rejects invalid and repeated SKUs by exact trimmed text', () => {
    expect(targetsOf(simpleDraft({ sku: 'x'.repeat(65) }))).toEqual(['row..sku']);
    expect(targetsOf(simpleDraft({ sku: 'bad\u0007sku' }))).toEqual(['row..sku']);

    let draft = namedDraft(draftWithOptions([{ name: 'Size', values: ['S', 'M', 'L'] }]));
    const [first, second, third] = resolveVariants(draft).rows;
    for (const [row, sku] of [
      [first!, 'TEST-A'],
      [second!, ' TEST-A '],
      [third!, 'test-a'],
    ] as const) {
      draft = withRow(draft, row.key, { regularPrice: '1', sku });
    }
    const issues = evaluateProductDraft(draft).issues;
    expect(issues).toEqual([
      {
        target: ISSUE_TARGETS.rowField(second!.key, 'sku'),
        message: 'Each variant needs its own SKU.',
        immediate: true,
      },
    ]);
  });
});

describe('option issues', () => {
  it('flags incomplete options only after errors are revealed, and bad text immediately', () => {
    let draft = productDraftReducer(simpleDraft(), { type: 'addOption' });
    const option = draft.options[0]!;
    expect(evaluateProductDraft(draft).issues).toEqual([
      {
        target: `option.${option.id}.name`,
        message: 'Name this option or remove it.',
        immediate: false,
      },
      {
        target: `value.${option.values[0]!.id}`,
        message: 'Enter a value or remove it.',
        immediate: false,
      },
    ]);

    draft = applyDraftActions(
      [
        { type: 'removeValue', optionId: option.id, valueId: option.values[0]!.id },
        { type: 'renameOption', optionId: option.id, name: 'Size' },
      ],
      draft
    );
    expect(evaluateProductDraft(draft).issues).toEqual([
      {
        target: `option.${option.id}.values`,
        message: 'Add at least one value to this option.',
        immediate: false,
      },
    ]);
  });

  it('flags invalid and duplicate names and values immediately', () => {
    const draft = simpleDraft();
    const built = draftWithOptions(
      [
        { name: 'Size', values: ['S', ' s ', 'Bad\u0007'] },
        { name: ' size ', values: ['L'] },
        { name: 'x'.repeat(81), values: ['L'] },
      ],
      draft
    );
    const messages = evaluateProductDraft(built)
      .issues.filter((issue) => issue.immediate)
      .map((issue) => issue.message);
    expect(messages).toEqual([
      'Values within an option must be different.',
      'Use a single-line value of up to 100 characters.',
      'Option names must be different.',
      'Use a single-line option name of up to 80 characters.',
    ]);
  });

  it('rejects more than eight options and more than 100 variants', () => {
    const tooManyOptions: ProductDraft = {
      ...simpleDraft(),
      options: Array.from({ length: 9 }, (_, index) => ({
        id: `o${index}`,
        name: `Option ${index}`,
        values: [{ id: `v${index}`, text: 'x' }],
      })),
    };
    expect(targetsOf(tooManyOptions)).toContain('options');

    const overLimit = draftWithOptions(
      [
        { name: 'A', values: Array.from({ length: 11 }, (_, index) => `a${index}`) },
        { name: 'B', values: Array.from({ length: 10 }, (_, index) => `b${index}`) },
      ],
      simpleDraft()
    );
    expect(evaluateProductDraft(overLimit)).toEqual({
      issues: [
        {
          target: 'variants',
          message: 'These options make more than 100 variants. Remove a value or an option.',
          immediate: true,
        },
      ],
    });
  });

  it('rejects a combination label the server would refuse as too long or repeated', () => {
    const long = draftWithOptions(
      [
        { name: 'a'.repeat(80), values: ['x'.repeat(100)] },
        { name: 'b'.repeat(80), values: ['y'.repeat(100)] },
      ],
      simpleDraft()
    );
    const longRow = resolveVariants(long).rows[0]!;
    expect(evaluateProductDraft(withRow(long, longRow.key, { regularPrice: '1' })).issues).toEqual([
      {
        target: ISSUE_TARGETS.rowField(longRow.key, 'label'),
        message: 'This option combination is too long. Shorten its names or values.',
        immediate: true,
      },
    ]);

    let repeated = draftWithOptions(
      [
        { name: 'A', values: ['x / B: y', 'x'] },
        { name: 'B', values: ['z', 'y / B: z'] },
      ],
      namedDraft(createEmptyProductDraft())
    );
    const rows = resolveVariants(repeated).rows;
    for (const row of rows) repeated = withRow(repeated, row.key, { regularPrice: '1' });
    expect(evaluateProductDraft(repeated).issues).toEqual([
      {
        target: ISSUE_TARGETS.rowField(rows[3]!.key, 'label'),
        message: 'Each variant needs a different combination.',
        immediate: true,
      },
    ]);
  });
});
