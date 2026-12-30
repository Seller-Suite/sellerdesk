import { createEmptyProductDraft } from '@/catalog/productDraft/draftModel';
import { EMPTY_ROW_FIELDS } from '@/catalog/productDraft/constants';
import {
  countHiddenRowEntries,
  findVisibleIssueMessage,
  getRowFields,
  hasEnteredRowFields,
  ISSUE_TARGETS,
  isBlank,
  parseDiscount,
  parseMajorUnitsToMinor,
  parsePercentToBasisPoints,
  previewSalePriceMinor,
} from '@/catalog/productDraft/utils';

describe('parseMajorUnitsToMinor', () => {
  it.each([
    ['499', 49900],
    ['499.5', 49950],
    ['499.50', 49950],
    ['0', 0],
    ['0.05', 5],
    ['  12.34 ', 1234],
    ['21474836.47', 2147483647],
  ])('reads %p as %p minor units', (text, minor) => {
    expect(parseMajorUnitsToMinor(text)).toBe(minor);
  });

  it.each([
    '',
    ' ',
    '-1',
    '1e3',
    '1,000',
    '.5',
    '5.',
    '1.234',
    'abc',
    '12345678901',
    '21474836.48',
  ])('rejects %p', (text) => {
    expect(parseMajorUnitsToMinor(text)).toBeUndefined();
  });
});

describe('parsePercentToBasisPoints', () => {
  it.each([
    ['12.5', 1250],
    ['0', 0],
    ['100', 10000],
    ['7.05', 705],
  ])('reads %p as %p basis points', (text, basisPoints) => {
    expect(parsePercentToBasisPoints(text)).toBe(basisPoints);
  });

  it.each(['100.01', '101', '1000', '-5', 'ten', ''])('rejects %p', (text) => {
    expect(parsePercentToBasisPoints(text)).toBeUndefined();
  });
});

describe('parseDiscount and previewSalePriceMinor', () => {
  const base = { ...EMPTY_ROW_FIELDS, regularPrice: '199.99' };

  it('reads flat and percent discounts and ignores none', () => {
    expect(parseDiscount({ ...base, discountKind: 'flat', discountValue: '50' })).toEqual({
      kind: 'flat',
      amountMinor: 5000,
    });
    expect(parseDiscount({ ...base, discountKind: 'percent', discountValue: '10' })).toEqual({
      kind: 'percent',
      basisPoints: 1000,
    });
    expect(parseDiscount({ ...base, discountKind: 'none', discountValue: '10' })).toBeUndefined();
  });

  it('returns nothing for an unusable discount entry', () => {
    expect(parseDiscount({ ...base, discountKind: 'flat', discountValue: 'x' })).toBeUndefined();
    expect(
      parseDiscount({ ...base, discountKind: 'percent', discountValue: '200' })
    ).toBeUndefined();
  });

  it('estimates the discounted price with the shared half-up rounding', () => {
    expect(previewSalePriceMinor({ ...base, discountKind: 'percent', discountValue: '10' })).toBe(
      17999
    );
    expect(previewSalePriceMinor({ ...base, discountKind: 'flat', discountValue: '50' })).toBe(
      14999
    );
  });

  it('has no estimate without a discount, a valid price, or a discount within the price', () => {
    expect(previewSalePriceMinor(base)).toBeUndefined();
    expect(
      previewSalePriceMinor({
        ...base,
        regularPrice: 'abc',
        discountKind: 'flat',
        discountValue: '5',
      })
    ).toBeUndefined();
    expect(
      previewSalePriceMinor({ ...base, discountKind: 'flat', discountValue: '500' })
    ).toBeUndefined();
  });
});

describe('small helpers', () => {
  it('reads stored row fields and falls back to an empty row', () => {
    const draft = {
      ...createEmptyProductDraft(),
      rowFields: { 'v1,v2': { ...EMPTY_ROW_FIELDS, sku: 'TEST-SKU' } },
    };
    expect(getRowFields(draft, 'v1,v2').sku).toBe('TEST-SKU');
    expect(getRowFields(draft, 'other')).toBe(EMPTY_ROW_FIELDS);
  });

  it('detects blank text', () => {
    expect(isBlank('  \t')).toBe(true);
    expect(isBlank(' a ')).toBe(false);
  });

  it('names issue targets consistently', () => {
    expect(ISSUE_TARGETS.productField('name')).toBe('product.name');
    expect(ISSUE_TARGETS.optionName('o1')).toBe('option.o1.name');
    expect(ISSUE_TARGETS.optionValues('o1')).toBe('option.o1.values');
    expect(ISSUE_TARGETS.value('v2')).toBe('value.v2');
    expect(ISSUE_TARGETS.rowField('v1,v2', 'sku')).toBe('row.v1,v2.sku');
  });

  it('shows immediate issues always and the rest only when errors are revealed', () => {
    const issues = [
      { target: 'a', message: 'required', immediate: false },
      { target: 'b', message: 'format', immediate: true },
    ];
    expect(findVisibleIssueMessage(issues, 'a', false)).toBeUndefined();
    expect(findVisibleIssueMessage(issues, 'a', true)).toBe('required');
    expect(findVisibleIssueMessage(issues, 'b', false)).toBe('format');
    expect(findVisibleIssueMessage(issues, 'missing', true)).toBeUndefined();
  });
});

describe('hidden row entries', () => {
  it('detects any typed field in a row', () => {
    expect(hasEnteredRowFields(EMPTY_ROW_FIELDS)).toBe(false);
    expect(hasEnteredRowFields({ ...EMPTY_ROW_FIELDS, sku: 'TEST-SKU' })).toBe(true);
    expect(hasEnteredRowFields({ ...EMPTY_ROW_FIELDS, regularPrice: '1' })).toBe(true);
    expect(hasEnteredRowFields({ ...EMPTY_ROW_FIELDS, discountKind: 'flat' })).toBe(true);
    expect(hasEnteredRowFields({ ...EMPTY_ROW_FIELDS, discountValue: '5' })).toBe(true);
    expect(hasEnteredRowFields({ ...EMPTY_ROW_FIELDS, discountEntries: { flat: '5' } })).toBe(true);
    expect(hasEnteredRowFields({ ...EMPTY_ROW_FIELDS, discountEntries: { flat: ' ' } })).toBe(
      false
    );
  });

  it('counts only typed rows that no visible row uses', () => {
    const draft = {
      ...createEmptyProductDraft(),
      rowFields: {
        '': { ...EMPTY_ROW_FIELDS, regularPrice: '9' },
        'v1,v2': { ...EMPTY_ROW_FIELDS, sku: 'TEST-A' },
        'v3,v4': { ...EMPTY_ROW_FIELDS },
        'v5,v6': { ...EMPTY_ROW_FIELDS, sku: 'TEST-B' },
      },
    };
    expect(countHiddenRowEntries(draft, ['v5,v6'])).toBe(2);
    expect(countHiddenRowEntries(draft, ['', 'v1,v2', 'v5,v6'])).toBe(0);
    expect(countHiddenRowEntries(createEmptyProductDraft(), [''])).toBe(0);
  });
});
