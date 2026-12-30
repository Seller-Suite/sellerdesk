import { ORDER_LINES_MAX, ORDER_LINE_QUANTITY_MAX } from '@repo/contracts';

import { ORDER_LINES_COPY as copy } from '../../../src/manualOrder/orderLines/constants';
import {
  createDraftOrderLines,
  parseDraftLineQuantity,
  projectDraftOrderLines,
  reduceDraftOrderLines,
} from '../../../src/manualOrder/orderLines/state';
import type {
  DraftCatalogVariant,
  DraftOrderLinesAction,
  DraftOrderLinesState,
  DraftVariantSelection,
} from '../../../src/manualOrder/orderLines/types';

const ID = (number: number) => `00000000-0000-4000-8000-${number.toString(16).padStart(12, '0')}`;

/** Synthetic, schema-valid catalog data; the server's actual availability is represented explicitly. */
function selection(
  index = 10,
  overrides: Partial<DraftCatalogVariant> = {}
): DraftVariantSelection {
  const variant = {
    id: ID(index),
    productId: ID(1000),
    productName: 'Cotton kurta',
    sku: 'KUR-BL-M',
    label: 'Blue / M',
    currency: 'INR',
    salePriceMinor: 24900,
    taxBasisPoints: 500,
    onHand: 10,
    reserved: 3,
    available: 7,
    version: 2,
    ...overrides,
  };
  return { variantId: variant.id, variant };
}

/** Applies the reducer steps without mutating the original state. */
function edit(...actions: DraftOrderLinesAction[]) {
  return actions.reduce(reduceDraftOrderLines, createDraftOrderLines());
}

/** A selected synthetic line for tests that exercise the independent projection boundary. */
function line(index: number, quantityText = '1') {
  const selected = selection(index);
  return { ...selected, quantityText };
}

describe('manual order line state', () => {
  it.each(['', '0', '00000', '-1', '1.2', '1e2', '+1', ' 1', '10001', '999999', 'abc'])(
    'rejects non-positive, malformed or capped quantity %j',
    (value) => {
      expect(parseDraftLineQuantity(value)).toBeNull();
    }
  );
  it.each([
    ['1', 1],
    ['00001', 1],
    ['10000', 10000],
  ] as const)('accepts exact contract quantity %s', (text, expected) => {
    expect(parseDraftLineQuantity(text)).toBe(expected);
  });

  it('adds each real distinct variant once and increments an existing variant case-insensitively', () => {
    const first = selection();
    const original = edit({ type: 'select', selection: first });
    const duplicate = {
      ...first,
      variantId: first.variantId.toUpperCase(),
      variant: { ...first.variant, id: first.variant.id.toUpperCase() },
    };
    const state = reduceDraftOrderLines(original, { type: 'select', selection: duplicate });
    expect(original.lines[0]?.quantityText).toBe('1');
    expect(state.lines).toHaveLength(1);
    expect(state.lines[0]?.quantityText).toBe('2');
    const two = reduceDraftOrderLines(state, { type: 'select', selection: selection(11) });
    expect(two.lines).toHaveLength(2);
    expect(projectDraftOrderLines(two)).toEqual({
      ok: true,
      lines: [
        { variantId: first.variantId, quantity: 2, discountMinor: 0 },
        { variantId: ID(11), quantity: 1, discountMinor: 0 },
      ],
      stockWarnings: [],
    });
  });

  it.each([
    null,
    'variant',
    { variantId: ID(10) },
    { variant: selection().variant },
    { ...selection(), variantId: 'not-a-real-id' },
    { ...selection(), variantId: ID(11) },
    selection(10, { available: 99 }),
  ])('refuses an invalid selection without adding a line: %j', (invalid) => {
    expect(edit({ type: 'select', selection: invalid })).toEqual({
      lines: [],
      notice: copy.invalidSelection,
    });
  });

  it('refuses unavailable new selections and repeated selection beyond the last known stock', () => {
    const empty = selection(10, { available: 0, reserved: 10 });
    expect(edit({ type: 'select', selection: empty })).toEqual({
      lines: [],
      notice: copy.stockLimit,
    });
    const single = selection(10, { available: 1, reserved: 9 });
    const state = edit(
      { type: 'select', selection: single },
      { type: 'select', selection: single }
    );
    expect(state.lines).toHaveLength(1);
    expect(state.lines[0]?.quantityText).toBe('1');
    expect(state.notice).toBe(copy.stockLimit);
  });

  it('caps distinct lines and quantities using the shared input contract', () => {
    let full = createDraftOrderLines();
    for (let i = 0; i < ORDER_LINES_MAX; i++)
      full = reduceDraftOrderLines(full, { type: 'select', selection: selection(i) });
    expect(full.lines).toHaveLength(ORDER_LINES_MAX);
    expect(
      reduceDraftOrderLines(full, { type: 'select', selection: selection(ORDER_LINES_MAX) })
    ).toMatchObject({ lines: full.lines, notice: copy.lineLimit });
    expect(
      reduceDraftOrderLines(full, { type: 'select', selection: selection(0) }).lines[0]
        ?.quantityText
    ).toBe('2');
    const high = selection(10, {
      onHand: ORDER_LINE_QUANTITY_MAX + 1,
      reserved: 0,
      available: ORDER_LINE_QUANTITY_MAX + 1,
    });
    const maximum = edit(
      { type: 'select', selection: high },
      { type: 'quantity', variantId: high.variantId, text: String(ORDER_LINE_QUANTITY_MAX) },
      { type: 'select', selection: high }
    );
    expect(maximum.notice).toBe(copy.quantityLimit);
    expect(maximum.lines[0]?.quantityText).toBe(String(ORDER_LINE_QUANTITY_MAX));
  });

  it('preserves incomplete text without projecting stale quantities and refuses duplicate add until corrected', () => {
    const variant = selection();
    let state = edit(
      { type: 'select', selection: variant },
      { type: 'quantity', variantId: variant.variantId, text: '' }
    );
    expect(state.lines[0]?.quantityText).toBe('');
    expect(projectDraftOrderLines(state)).toEqual({
      ok: false,
      errors: { [variant.variantId]: copy.quantityInvalid },
      stockWarnings: [],
    });
    state = reduceDraftOrderLines(state, { type: 'select', selection: variant });
    expect(state.notice).toBe(copy.quantityInvalid);
    expect(state.lines[0]?.quantityText).toBe('');
    state = reduceDraftOrderLines(state, {
      type: 'quantity',
      variantId: variant.variantId,
      text: '999999',
    });
    expect(state.notice).toBe(copy.quantityInvalid);
    state = reduceDraftOrderLines(state, {
      type: 'quantity',
      variantId: variant.variantId,
      text: '8',
    });
    expect(state.notice).toBe(copy.stockLimit);
    expect(state.lines[0]?.quantityText).toBe('');
    state = reduceDraftOrderLines(state, {
      type: 'quantity',
      variantId: variant.variantId,
      text: '6',
    });
    expect(projectDraftOrderLines(state)).toEqual({
      ok: true,
      lines: [{ variantId: variant.variantId, quantity: 6, discountMinor: 0 }],
      stockWarnings: [],
    });
  });

  it('refreshes actual lower stock without reducing the draft, allows reductions, and never asserts stock is reserved', () => {
    const variant = selection();
    const lower = selection(10, {
      version: 3,
      onHand: 3,
      reserved: 1,
      available: 2,
      salePriceMinor: 30000,
    });
    let state = edit(
      { type: 'select', selection: variant },
      { type: 'quantity', variantId: variant.variantId, text: '5' },
      { type: 'refresh', selection: lower }
    );
    expect(state.lines[0]?.variant).toEqual(lower.variant);
    expect(state.lines[0]?.quantityText).toBe('5');
    expect(projectDraftOrderLines(state)).toEqual({
      ok: true,
      lines: [{ variantId: variant.variantId, quantity: 5, discountMinor: 0 }],
      stockWarnings: [{ variantId: variant.variantId, quantity: 5, available: 2 }],
    });
    state = reduceDraftOrderLines(state, {
      type: 'quantity',
      variantId: variant.variantId,
      text: '4',
    });
    expect(state.lines[0]?.quantityText).toBe('4');
    expect(projectDraftOrderLines(state).stockWarnings).toEqual([
      { variantId: variant.variantId, quantity: 4, available: 2 },
    ]);
    state = reduceDraftOrderLines(state, {
      type: 'quantity',
      variantId: variant.variantId,
      text: '5',
    });
    expect(state.notice).toBe(copy.stockLimit);
    expect(state.lines[0]?.quantityText).toBe('4');
    state = reduceDraftOrderLines(state, {
      type: 'quantity',
      variantId: variant.variantId,
      text: '2',
    });
    expect(projectDraftOrderLines(state).stockWarnings).toEqual([]);
  });

  it('refreshes on duplicate selection even when no additional unit is available, and refuses stale versions', () => {
    const first = selection();
    const lower = selection(10, { version: 3, reserved: 9, available: 1 });
    const original = edit({ type: 'select', selection: first });
    const refreshed = reduceDraftOrderLines(original, { type: 'select', selection: lower });
    expect(refreshed.lines[0]?.variant).toEqual(lower.variant);
    expect(refreshed.lines[0]?.quantityText).toBe('1');
    expect(refreshed.notice).toBe(copy.stockLimit);
    for (const action of [
      { type: 'select', selection: first },
      { type: 'refresh', selection: first },
    ] as const) {
      const stale = reduceDraftOrderLines(refreshed, action);
      expect(stale.notice).toBe(copy.staleSelection);
      expect(stale.lines).toEqual(refreshed.lines);
    }
    expect(reduceDraftOrderLines(refreshed, { type: 'refresh', selection: selection(11) })).toBe(
      refreshed
    );
  });

  it('removes a known line and never adds one through quantity or refresh; reset clears the entire state', () => {
    const variant = selection();
    const state = edit({ type: 'select', selection: variant });
    expect(reduceDraftOrderLines(state, { type: 'quantity', variantId: ID(12), text: '3' })).toBe(
      state
    );
    expect(reduceDraftOrderLines(state, { type: 'remove', variantId: ID(12) })).toBe(state);
    const removed = reduceDraftOrderLines(state, {
      type: 'remove',
      variantId: variant.variantId.toUpperCase(),
    });
    expect(removed).toEqual(createDraftOrderLines());
    expect(reduceDraftOrderLines(state, { type: 'reset' })).toEqual(createDraftOrderLines());
  });

  it('fails closed when the projection receives empty, excessive, duplicated or invalid draft data', () => {
    expect(projectDraftOrderLines(createDraftOrderLines())).toEqual({
      ok: false,
      errors: { lines: copy.empty },
      stockWarnings: [],
    });
    const over: DraftOrderLinesState = {
      lines: Array.from({ length: ORDER_LINES_MAX + 1 }, (_, index) => line(index)),
      notice: null,
    };
    expect(projectDraftOrderLines(over)).toEqual({
      ok: false,
      errors: { lines: copy.lineLimit },
      stockWarnings: [],
    });
    const duplicate = { lines: [line(10), line(10)], notice: null };
    expect(projectDraftOrderLines(duplicate)).toEqual({
      ok: false,
      errors: { [ID(10)]: copy.invalidSelection },
      stockWarnings: [],
    });
    const malformedKey = { lines: [{ ...line(10), variantId: '__proto__' }], notice: null };
    const rejected = projectDraftOrderLines(malformedKey);
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(Object.hasOwn(rejected.errors, '__proto__')).toBe(true);
    const mismatched = { lines: [{ ...line(10), variantId: ID(11) }], notice: null };
    expect(projectDraftOrderLines(mismatched)).toEqual({
      ok: false,
      errors: { [ID(11)]: copy.invalidSelection },
      stockWarnings: [],
    });
  });
});
