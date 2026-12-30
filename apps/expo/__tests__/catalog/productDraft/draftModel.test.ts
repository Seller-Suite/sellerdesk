import { resolveVariants } from '@/catalog/productDraft/combinations';
import {
  canAddOption,
  canAddValue,
  createEmptyProductDraft,
  productDraftReducer,
} from '@/catalog/productDraft/draftModel';
import type { ProductDraft } from '@/catalog/productDraft/types';

import { applyDraftActions, draftWithOptions } from '../../utils/productDraftTestUtils';

describe('createEmptyProductDraft', () => {
  it('starts as a simple product with nothing entered', () => {
    expect(createEmptyProductDraft()).toEqual({
      name: '',
      description: '',
      category: '',
      options: [],
      rowFields: {},
      removedOptions: [],
      removedValues: [],
      nextId: 1,
    });
  });
});

describe('productDraftReducer', () => {
  it('sets product text fields', () => {
    const draft = applyDraftActions([
      { type: 'setProductField', field: 'name', value: 'TEST-ONLY Tee' },
      { type: 'setProductField', field: 'description', value: 'Soft' },
      { type: 'setProductField', field: 'category', value: 'Shirts' },
    ]);
    expect(draft).toMatchObject({ name: 'TEST-ONLY Tee', description: 'Soft', category: 'Shirts' });
  });

  it('adds an option with one blank value and unique local ids', () => {
    const draft = applyDraftActions([{ type: 'addOption' }, { type: 'addOption' }]);
    expect(draft.options.map((option) => option.id)).toEqual(['o1', 'o3']);
    expect(draft.options[0]!.values).toEqual([{ id: 'v2', text: '' }]);
    expect(draft.nextId).toBe(5);
  });

  it('stops adding options at the shared per-variant limit', () => {
    let draft = createEmptyProductDraft();
    for (let count = 0; count < 8; count += 1) {
      draft = productDraftReducer(draft, { type: 'addOption' });
    }
    expect(canAddOption(draft)).toBe(false);
    expect(productDraftReducer(draft, { type: 'addOption' })).toBe(draft);
  });

  it('renames options and edits, adds and removes values', () => {
    let draft = draftWithOptions([{ name: 'Size', values: ['S', 'M'] }]);
    const option = draft.options[0]!;
    draft = productDraftReducer(draft, { type: 'renameOption', optionId: option.id, name: 'Fit' });
    draft = productDraftReducer(draft, {
      type: 'removeValue',
      optionId: option.id,
      valueId: option.values[0]!.id,
    });
    expect(draft.options[0]).toMatchObject({ name: 'Fit', values: [{ text: 'M' }] });
  });

  it('limits values per option', () => {
    let draft = draftWithOptions([{ name: 'Size', values: ['S'] }]);
    const optionId = draft.options[0]!.id;
    for (let count = 1; count < 100; count += 1) {
      draft = productDraftReducer(draft, { type: 'addValue', optionId });
    }
    expect(draft.options[0]!.values).toHaveLength(100);
    expect(canAddValue(draft, optionId)).toBe(false);
    expect(productDraftReducer(draft, { type: 'addValue', optionId })).toBe(draft);
    expect(canAddValue(draft, 'missing')).toBe(false);
    expect(productDraftReducer(draft, { type: 'addValue', optionId: 'missing' })).toBe(draft);
  });

  it('sets aside a removed option and restores it with its values', () => {
    const draft = draftWithOptions([
      { name: 'Size', values: ['S', 'M'] },
      { name: 'Color', values: ['Red'] },
    ]);
    const size = draft.options[0]!;
    const removed = productDraftReducer(draft, { type: 'removeOption', optionId: size.id });
    expect(removed.options.map((option) => option.name)).toEqual(['Color']);
    expect(removed.removedOptions).toEqual([size]);

    const restored = productDraftReducer(removed, { type: 'restoreOption', optionId: size.id });
    expect(restored.options.map((option) => option.name)).toEqual(['Size', 'Color']);
    expect(restored.removedOptions).toEqual([]);
    expect(restored.options[0]).toEqual(size);
  });

  it('does not keep an empty option and ignores unknown options', () => {
    const draft = productDraftReducer(createEmptyProductDraft(), { type: 'addOption' });
    const removed = productDraftReducer(draft, { type: 'removeOption', optionId: 'o1' });
    expect(removed.options).toEqual([]);
    expect(removed.removedOptions).toEqual([]);
    expect(productDraftReducer(draft, { type: 'removeOption', optionId: 'nope' })).toBe(draft);
    expect(productDraftReducer(draft, { type: 'restoreOption', optionId: 'nope' })).toBe(draft);
  });

  it('keeps an option that only has a name or only a value, and keeps all entered options for undo', () => {
    let draft = createEmptyProductDraft();
    for (let count = 0; count < 10; count += 1) {
      draft = productDraftReducer(draft, { type: 'addOption' });
      const option = draft.options[0]!;
      draft = productDraftReducer(draft, {
        type: 'renameOption',
        optionId: option.id,
        name: count % 2 === 0 ? `Name ${count}` : '',
      });
      if (count % 2 === 1) {
        draft = productDraftReducer(draft, {
          type: 'setValueText',
          optionId: option.id,
          valueId: option.values[0]!.id,
          text: `Value ${count}`,
        });
      }
      draft = productDraftReducer(draft, { type: 'removeOption', optionId: option.id });
    }
    expect(draft.removedOptions).toHaveLength(10);
    expect(draft.removedOptions[0]!.name).toBe('Name 0');
  });

  it('will not restore an option while the product is at the option limit', () => {
    let draft = draftWithOptions([{ name: 'Size', values: ['S'] }]);
    const size = draft.options[0]!;
    draft = productDraftReducer(draft, { type: 'removeOption', optionId: size.id });
    for (let count = 0; count < 8; count += 1) {
      draft = productDraftReducer(draft, { type: 'addOption' });
    }
    expect(productDraftReducer(draft, { type: 'restoreOption', optionId: size.id })).toBe(draft);
  });

  it('sets aside a removed value and restores it into its option', () => {
    const draft = draftWithOptions([{ name: 'Size', values: ['S', 'M'] }]);
    const option = draft.options[0]!;
    const small = option.values[0]!;
    const removed = productDraftReducer(draft, {
      type: 'removeValue',
      optionId: option.id,
      valueId: small.id,
    });
    expect(removed.removedValues).toEqual([{ optionId: option.id, value: small }]);

    const restored = productDraftReducer(removed, {
      type: 'restoreValue',
      optionId: option.id,
      valueId: small.id,
    });
    expect(restored.options[0]!.values.map((value) => value.text)).toEqual(['S', 'M']);
    expect(restored.removedValues).toEqual([]);
  });

  it('ignores blank, unknown and over-limit value changes', () => {
    let draft = draftWithOptions([{ name: 'Size', values: ['S'] }]);
    const option = draft.options[0]!;
    draft = productDraftReducer(draft, { type: 'addValue', optionId: option.id });
    const blank = draft.options[0]!.values[1]!;
    const withoutBlank = productDraftReducer(draft, {
      type: 'removeValue',
      optionId: option.id,
      valueId: blank.id,
    });
    expect(withoutBlank.options[0]!.values).toHaveLength(1);
    expect(withoutBlank.removedValues).toEqual([]);

    expect(
      productDraftReducer(draft, { type: 'removeValue', optionId: 'nope', valueId: blank.id })
    ).toBe(draft);
    expect(
      productDraftReducer(draft, { type: 'removeValue', optionId: option.id, valueId: 'nope' })
    ).toBe(draft);
    expect(
      productDraftReducer(draft, { type: 'restoreValue', optionId: option.id, valueId: 'nope' })
    ).toBe(draft);
  });

  it('will not restore a value into a full option, and preserves every entered value for undo', () => {
    let draft = draftWithOptions([{ name: 'Size', values: ['S'] }]);
    const optionId = draft.options[0]!.id;
    for (let count = 0; count < 101; count += 1) {
      draft = productDraftReducer(draft, { type: 'addValue', optionId });
      const added = draft.options[0]!.values.at(-1)!;
      draft = productDraftReducer(draft, {
        type: 'setValueText',
        optionId,
        valueId: added.id,
        text: `Value ${count}`,
      });
      draft = productDraftReducer(draft, { type: 'removeValue', optionId, valueId: added.id });
    }
    expect(draft.removedValues).toHaveLength(101);
    expect(draft.removedValues[0]!.value.text).toBe('Value 0');

    let full: ProductDraft = draft;
    const target = draft.removedValues[0]!;
    for (let count = 0; count < 99; count += 1) {
      full = productDraftReducer(full, { type: 'addValue', optionId });
    }
    expect(
      productDraftReducer(full, { type: 'restoreValue', optionId, valueId: target.value.id })
    ).toBe(full);
  });

  it('merges row edits into a row, keeping its other fields', () => {
    const draft = applyDraftActions([
      { type: 'setRowFields', rowKey: '', patch: { sku: 'TEST-SKU' } },
      { type: 'setRowFields', rowKey: '', patch: { regularPrice: '10' } },
    ]);
    expect(draft.rowFields['']).toEqual({
      sku: 'TEST-SKU',
      regularPrice: '10',
      discountKind: 'none',
      discountValue: '',
    });
  });
});

describe('reversible edits', () => {
  it('keeps what was entered for a row through a removed option and its restore', () => {
    let draft = draftWithOptions([{ name: 'Size', values: ['S', 'M'] }]);
    const rowKey = resolveVariants(draft).rows[0]!.key;
    draft = productDraftReducer(draft, {
      type: 'setRowFields',
      rowKey,
      patch: { sku: 'TEST-S', regularPrice: '120' },
    });

    const size = draft.options[0]!;
    draft = productDraftReducer(draft, { type: 'removeOption', optionId: size.id });
    expect(resolveVariants(draft).rows.map((row) => row.key)).toEqual(['']);

    draft = productDraftReducer(draft, { type: 'restoreOption', optionId: size.id });
    const restoredRow = resolveVariants(draft).rows[0]!;
    expect(restoredRow.key).toBe(rowKey);
    expect(draft.rowFields[rowKey]).toMatchObject({ sku: 'TEST-S', regularPrice: '120' });
  });

  it('keeps the simple product fields while options exist and uses them again without options', () => {
    let draft = applyDraftActions([
      { type: 'setRowFields', rowKey: '', patch: { sku: 'TEST-ONE', regularPrice: '99' } },
    ]);
    draft = draftWithOptions([{ name: 'Size', values: ['S'] }], draft);
    expect(resolveVariants(draft).rows[0]!.key).not.toBe('');
    expect(draft.rowFields['']).toMatchObject({ sku: 'TEST-ONE', regularPrice: '99' });

    draft = productDraftReducer(draft, { type: 'removeOption', optionId: draft.options[0]!.id });
    expect(resolveVariants(draft).rows[0]!.key).toBe('');
    expect(draft.rowFields['']).toMatchObject({ sku: 'TEST-ONE', regularPrice: '99' });
  });
});

describe('stale and reversible variant edits', () => {
  it('ignores callbacks targeting hidden rows, removed options and removed values, without losing saved fields', () => {
    let draft = draftWithOptions([{ name: 'Size', values: ['S', 'M'] }]);
    const option = draft.options[0]!;
    const valueId = option.values[0]!.id;
    const key = resolveVariants(draft).rows[0]!.key;
    draft = productDraftReducer(draft, {
      type: 'setRowFields',
      rowKey: key,
      patch: { regularPrice: '99' },
    });
    const removed = productDraftReducer(draft, {
      type: 'removeValue',
      optionId: option.id,
      valueId,
    });
    expect(
      productDraftReducer(removed, {
        type: 'setRowFields',
        rowKey: key,
        patch: { regularPrice: '0' },
      })
    ).toBe(removed);
    expect(
      productDraftReducer(removed, {
        type: 'setValueText',
        optionId: option.id,
        valueId,
        text: 'stale',
      })
    ).toBe(removed);
    const withoutOption = productDraftReducer(removed, {
      type: 'removeOption',
      optionId: option.id,
    });
    expect(
      productDraftReducer(withoutOption, {
        type: 'renameOption',
        optionId: option.id,
        name: 'stale',
      })
    ).toBe(withoutOption);
    const restored = applyDraftActions(
      [
        { type: 'restoreOption', optionId: option.id },
        { type: 'restoreValue', optionId: option.id, valueId },
      ],
      withoutOption
    );
    expect(resolveVariants(restored).rows[0]!.key).toBe(key);
    expect(restored.rowFields[key]!.regularPrice).toBe('99');
  });

  it('keeps cleared entries which still own hidden row details, and options with removed values', () => {
    let draft = draftWithOptions([{ name: 'Size', values: ['S'] }]);
    const option = draft.options[0]!;
    const valueId = option.values[0]!.id;
    const key = resolveVariants(draft).rows[0]!.key;
    draft = applyDraftActions(
      [
        { type: 'setRowFields', rowKey: key, patch: { regularPrice: '99' } },
        { type: 'setValueText', optionId: option.id, valueId, text: '' },
        { type: 'renameOption', optionId: option.id, name: '' },
      ],
      draft
    );
    const removedOption = productDraftReducer(draft, { type: 'removeOption', optionId: option.id });
    expect(removedOption.removedOptions[0]!.id).toBe(option.id);
    const removedValue = productDraftReducer(draft, {
      type: 'removeValue',
      optionId: option.id,
      valueId,
    });
    expect(removedValue.removedValues[0]!.value.id).toBe(valueId);
    const removedBoth = productDraftReducer(removedValue, {
      type: 'removeOption',
      optionId: option.id,
    });
    expect(removedBoth.removedOptions[0]!.id).toBe(option.id);
    const restored = applyDraftActions(
      [
        { type: 'restoreOption', optionId: option.id },
        { type: 'restoreValue', optionId: option.id, valueId },
        { type: 'renameOption', optionId: option.id, name: 'Size' },
        { type: 'setValueText', optionId: option.id, valueId, text: 'S' },
      ],
      removedBoth
    );
    expect(restored.rowFields[resolveVariants(restored).rows[0]!.key]!.regularPrice).toBe('99');
  });

  it('never reinterprets flat and percentage values; switching back restores the corresponding text', () => {
    const rowKey = '';
    let draft = applyDraftActions([
      {
        type: 'setRowFields',
        rowKey,
        patch: { regularPrice: '100', discountKind: 'flat', discountValue: '25.50' },
      },
    ]);
    draft = productDraftReducer(draft, {
      type: 'setRowFields',
      rowKey,
      patch: { discountKind: 'percent' },
    });
    expect(draft.rowFields[rowKey]!.discountValue).toBe('');
    expect(
      productDraftReducer(draft, {
        type: 'setRowFields',
        rowKey,
        expectedDiscountKind: 'flat',
        patch: { discountValue: '1' },
      })
    ).toBe(draft);
    draft = productDraftReducer(draft, {
      type: 'setRowFields',
      rowKey,
      expectedDiscountKind: 'percent',
      patch: { discountValue: '10' },
    });
    draft = productDraftReducer(draft, {
      type: 'setRowFields',
      rowKey,
      patch: { discountKind: 'flat' },
    });
    expect(draft.rowFields[rowKey]!.discountValue).toBe('25.50');
    draft = productDraftReducer(draft, {
      type: 'setRowFields',
      rowKey,
      patch: { discountKind: 'none' },
    });
    expect(draft.rowFields[rowKey]!.discountValue).toBe('');
    draft = productDraftReducer(draft, {
      type: 'setRowFields',
      rowKey,
      patch: { discountKind: 'percent' },
    });
    expect(draft.rowFields[rowKey]!.discountValue).toBe('10');
  });
});
