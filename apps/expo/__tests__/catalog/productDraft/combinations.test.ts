import { getActiveOptions, resolveVariants } from '@/catalog/productDraft/combinations';
import { createEmptyProductDraft, productDraftReducer } from '@/catalog/productDraft/draftModel';
import type { ProductDraft } from '@/catalog/productDraft/types';

import { draftWithOptions } from '../../utils/productDraftTestUtils';

describe('resolveVariants', () => {
  it('gives a simple product one default row', () => {
    const resolved = resolveVariants(createEmptyProductDraft());
    expect(resolved.overLimit).toBe(false);
    expect(resolved.active).toEqual([]);
    expect(resolved.rows).toEqual([
      {
        key: '',
        displayLabel: 'Default variant',
        accessibleLabel: 'Default variant',
        serverLabel: '',
        options: [],
      },
    ]);
  });

  it('keeps a half-built option from changing a simple product', () => {
    const draft = productDraftReducer(createEmptyProductDraft(), { type: 'addOption' });
    expect(resolveVariants(draft).rows.map((row) => row.key)).toEqual(['']);
  });

  it('builds every combination in entry order with server-style labels', () => {
    const draft = draftWithOptions([
      { name: 'Size', values: ['S', 'M'] },
      { name: 'Color', values: ['Red', 'Blue'] },
    ]);
    const { rows } = resolveVariants(draft);
    expect(rows.map((row) => row.displayLabel)).toEqual([
      'S / Red',
      'S / Blue',
      'M / Red',
      'M / Blue',
    ]);
    expect(rows[0]).toMatchObject({
      accessibleLabel: 'Size: S, Color: Red',
      serverLabel: 'Color: Red / Size: S',
      options: [
        { name: 'Size', value: 'S' },
        { name: 'Color', value: 'Red' },
      ],
    });
    expect(new Set(rows.map((row) => row.key)).size).toBe(4);
  });

  it('keeps a row key when a value or option is renamed, and changes it when the value set changes', () => {
    const draft = draftWithOptions([{ name: 'Size', values: ['S', 'M'] }]);
    const before = resolveVariants(draft).rows;
    const option = draft.options[0]!;
    const renamed = productDraftReducer(
      productDraftReducer(draft, {
        type: 'setValueText',
        optionId: option.id,
        valueId: option.values[0]!.id,
        text: 'Small',
      }),
      { type: 'renameOption', optionId: option.id, name: 'Dimension' }
    );
    const after = resolveVariants(renamed).rows;
    expect(after.map((row) => row.key)).toEqual(before.map((row) => row.key));
    expect(after[0]!.displayLabel).toBe('Small');
    expect(after[0]!.accessibleLabel).toBe('Dimension: Small');
  });

  it('makes a row key independent of option order', () => {
    const draft = draftWithOptions([
      { name: 'Size', values: ['S'] },
      { name: 'Color', values: ['Red'] },
    ]);
    const reversed: ProductDraft = { ...draft, options: [...draft.options].reverse() };
    expect(resolveVariants(reversed).rows[0]!.key).toBe(resolveVariants(draft).rows[0]!.key);
  });

  it('refuses to generate rows past the variant limit but allows exactly the limit', () => {
    const limit = draftWithOptions([
      { name: 'A', values: Array.from({ length: 10 }, (_, index) => `a${index}`) },
      { name: 'B', values: Array.from({ length: 10 }, (_, index) => `b${index}`) },
    ]);
    expect(resolveVariants(limit)).toMatchObject({ overLimit: false });
    expect(resolveVariants(limit).rows).toHaveLength(100);

    const tooMany = draftWithOptions([
      { name: 'A', values: Array.from({ length: 11 }, (_, index) => `a${index}`) },
      { name: 'B', values: Array.from({ length: 10 }, (_, index) => `b${index}`) },
    ]);
    expect(resolveVariants(tooMany)).toMatchObject({ overLimit: true, rows: [] });

    const manyOptions = draftWithOptions(
      Array.from({ length: 5 }, (_, index) => ({
        name: `Option ${index}`,
        values: ['1', '2', '3'],
      }))
    );
    expect(resolveVariants(manyOptions)).toMatchObject({ overLimit: true, rows: [] });
  });
});

describe('getActiveOptions', () => {
  it('drops invalid, blank and duplicate names and values, keeping the first of each', () => {
    const draft = draftWithOptions([
      { name: 'Size', values: ['S', ' s ', '', 'M'] },
      { name: ' size ', values: ['L'] },
      { name: 'Empty', values: [''] },
      { name: '', values: ['X'] },
      { name: 'Bad\u0007', values: ['X'] },
      { name: 'Fit', values: ['Bad\u0007', 'Slim'] },
    ]);
    expect(getActiveOptions(draft)).toEqual([
      {
        optionId: draft.options[0]!.id,
        name: 'Size',
        values: [
          { id: draft.options[0]!.values[0]!.id, text: 'S' },
          { id: draft.options[0]!.values[3]!.id, text: 'M' },
        ],
      },
      {
        optionId: draft.options[5]!.id,
        name: 'Fit',
        values: [{ id: draft.options[5]!.values[1]!.id, text: 'Slim' }],
      },
    ]);
  });

  it('ignores options beyond the shared per-variant limit', () => {
    const draft: ProductDraft = {
      ...createEmptyProductDraft(),
      options: Array.from({ length: 9 }, (_, index) => ({
        id: `o${index}`,
        name: `Option ${index}`,
        values: [{ id: `v${index}`, text: 'x' }],
      })),
    };
    expect(getActiveOptions(draft)).toHaveLength(8);
  });
});
