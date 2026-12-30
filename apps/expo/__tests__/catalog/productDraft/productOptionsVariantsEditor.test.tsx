import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { ThemeModeProvider } from '@repo/ui';
import { useEffect, useReducer, type PropsWithChildren } from 'react';

import { createEmptyProductDraft, productDraftReducer } from '@/catalog/productDraft/draftModel';
import {
  ProductOptionsVariantsEditor,
  type ProductOptionsVariantsEditorProps,
} from '@/catalog/productDraft/productOptionsVariantsEditor';
import type { ProductDraft } from '@/catalog/productDraft/types';
import { evaluateProductDraft } from '@/catalog/productDraft/validation';

import { draftWithOptions } from '../../utils/productDraftTestUtils';

const latest: { draft: ProductDraft } = { draft: createEmptyProductDraft() };

/** Supplies the theme the shared UI components read. */
function Wrapper({ children }: PropsWithChildren) {
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      {children}
    </ThemeModeProvider>
  );
}

/** Owns the draft the way a parent form would, and records the latest value for assertions. */
function Harness({
  initial,
  ...props
}: { initial?: ProductDraft } & Partial<ProductOptionsVariantsEditorProps>) {
  const [draft, dispatch] = useReducer(productDraftReducer, initial ?? createEmptyProductDraft());
  useEffect(() => {
    latest.draft = draft;
  });
  return <ProductOptionsVariantsEditor {...props} dispatch={dispatch} draft={draft} />;
}

/** Renders the editor inside a parent-like harness with the shared theme. */
async function renderEditor(props: Parameters<typeof Harness>[0] = {}) {
  return render(<Harness {...props} />, { wrapper: Wrapper });
}

beforeEach(() => {
  latest.draft = createEmptyProductDraft();
});

it('starts as a simple product with one default row, a stock note and no invented fields', async () => {
  await renderEditor();
  expect(screen.getByText('Pricing')).toBeOnTheScreen();
  expect(screen.getByText('Default variant')).toBeOnTheScreen();
  expect(screen.getByLabelText('Price for Default variant')).toBeOnTheScreen();
  expect(screen.getByLabelText('SKU for Default variant')).toBeOnTheScreen();
  expect(screen.getByText(/New variants start with zero stock/)).toBeOnTheScreen();
  expect(screen.queryByLabelText(/stock/i)).toBeNull();
  expect(screen.queryByText(/Variants \(/)).toBeNull();
});

it('records price and SKU as typed', async () => {
  await renderEditor();
  await fireEvent.changeText(screen.getByLabelText('Price for Default variant'), '499.5');
  await fireEvent.changeText(screen.getByLabelText('SKU for Default variant'), 'TEST-SKU');
  expect(latest.draft.rowFields['']).toMatchObject({ regularPrice: '499.5', sku: 'TEST-SKU' });
});

it('adds options and values, shows a row per combination and keeps row data across a rename', async () => {
  await renderEditor();
  await fireEvent.press(screen.getByRole('button', { name: 'Add option' }));
  await fireEvent.changeText(screen.getByLabelText('Option 1 name'), 'Size');
  await fireEvent.changeText(screen.getByLabelText('Size value 1'), 'S');
  await fireEvent.press(screen.getByRole('button', { name: 'Add value to Size' }));
  await fireEvent.changeText(screen.getByLabelText('Size value 2'), 'M');

  expect(screen.getByText('Variants (2)')).toBeOnTheScreen();
  await fireEvent.changeText(screen.getByLabelText('Price for Size: S'), '120');
  await fireEvent.changeText(screen.getByLabelText('Size value 1'), 'Small');

  expect(screen.getByLabelText('Price for Size: Small').props.value).toBe('120');
  expect(screen.getByText('Small')).toBeOnTheScreen();
});

it('says entered details are hidden, not lost, when options change and undoes cleanly', async () => {
  await renderEditor();
  await fireEvent.changeText(screen.getByLabelText('Price for Default variant'), '99');
  expect(screen.queryByText(/hidden variants/)).toBeNull();

  await fireEvent.press(screen.getByRole('button', { name: 'Add option' }));
  await fireEvent.changeText(screen.getByLabelText('Option 1 name'), 'Size');
  await fireEvent.changeText(screen.getByLabelText('Size value 1'), 'S');
  expect(
    screen.getByText(
      'Details entered for hidden variants: 1. Undo the option change to bring them back.'
    )
  ).toBeOnTheScreen();

  await fireEvent.changeText(screen.getByLabelText('Price for Size: S'), '120');
  await fireEvent.press(screen.getByRole('button', { name: 'Add option' }));
  await fireEvent.changeText(screen.getByLabelText('Option 2 name'), 'Color');
  await fireEvent.changeText(screen.getByLabelText('Color value 1'), 'Red');
  expect(screen.getByText(/hidden variants: 2\./)).toBeOnTheScreen();
  expect(screen.queryByLabelText('Price for Size: S')).toBeNull();

  await fireEvent.press(screen.getByRole('button', { name: 'Remove Color' }));
  expect(screen.getByLabelText('Price for Size: S').props.value).toBe('120');
  expect(screen.getByText(/hidden variants: 1\./)).toBeOnTheScreen();
});

it('does not note anything for options added to an untouched simple product', async () => {
  await renderEditor({ initial: draftWithOptions([{ name: 'Size', values: ['S'] }]) });
  expect(screen.queryByText(/hidden variants/)).toBeNull();
});

it('sets a removed value aside and brings it back with its entered price', async () => {
  await renderEditor({ initial: draftWithOptions([{ name: 'Size', values: ['S', 'M'] }]) });
  await fireEvent.changeText(screen.getByLabelText('Price for Size: S'), '120');
  await fireEvent.press(screen.getByRole('button', { name: 'Remove value S from Size' }));
  expect(screen.queryByLabelText('Price for Size: S')).toBeNull();

  await fireEvent.press(screen.getByRole('button', { name: 'Restore S (Size)' }));
  expect(screen.getByLabelText('Price for Size: S').props.value).toBe('120');
});

it('sets a removed option aside and brings it back', async () => {
  await renderEditor({ initial: draftWithOptions([{ name: 'Size', values: ['S'] }]) });
  await fireEvent.press(screen.getByRole('button', { name: 'Remove Size' }));
  expect(screen.getByLabelText('Price for Default variant')).toBeOnTheScreen();

  await fireEvent.press(screen.getByRole('button', { name: 'Restore Size' }));
  expect(screen.getByLabelText('Price for Size: S')).toBeOnTheScreen();
});

it('describes removed entries that have no name, and the number of an unnamed option', async () => {
  await renderEditor({
    initial: draftWithOptions([
      { name: '', values: ['X'] },
      { name: '', values: ['Y'] },
      { name: 'Fit', values: ['Slim'] },
    ]),
  });
  expect(screen.getByLabelText('Option 1 value 1')).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Remove Option 1' }));
  expect(screen.getByRole('button', { name: 'Restore option with X' })).toBeOnTheScreen();

  await fireEvent.press(screen.getByRole('button', { name: 'Remove value Y from Option 1' }));
  expect(screen.getByRole('button', { name: 'Restore Y (option)' })).toBeOnTheScreen();
});

it('describes a removed option that has no name or value', async () => {
  const draft = draftWithOptions([{ name: '', values: ['X'] }]);
  const option = draft.options[0]!;
  await renderEditor({
    initial: {
      ...draft,
      removedOptions: [
        { ...option, values: [{ id: 'v-blank', text: ' ' }] },
        { ...option, id: 'o-nameless', name: ' ', values: [] },
      ],
    },
  });
  expect(screen.getAllByRole('button', { name: 'Restore option' })).toHaveLength(2);
});

it('uses a blank value position in the remove name', async () => {
  await renderEditor({ initial: draftWithOptions([{ name: 'Size', values: ['S', ''] }]) });
  expect(screen.getByRole('button', { name: 'Remove value 2 from Size' })).toBeOnTheScreen();
});

it('offers flat and percent discounts and shows only an estimate of the result', async () => {
  await renderEditor();
  await fireEvent.changeText(screen.getByLabelText('Price for Default variant'), '200');
  expect(screen.queryByLabelText(/^Discount (INR|percent) for Default variant/)).toBeNull();

  await fireEvent.press(
    screen.getByRole('radio', { name: 'Percent discount for Default variant' })
  );
  await fireEvent.changeText(screen.getByLabelText('Discount percent for Default variant'), '10');
  expect(
    screen.getByText(
      /Estimated price after discount: .*180\.00\. The server sets the final price\./
    )
  ).toBeOnTheScreen();
  expect(screen.getByRole('radio', { name: 'Percent discount for Default variant' })).toBeChecked();

  await fireEvent.press(screen.getByRole('radio', { name: 'Flat discount for Default variant' }));
  expect(screen.getByLabelText('Discount INR for Default variant').props.value).toBe('');
  expect(screen.queryByText(/Estimated price after discount/)).toBeNull();
  await fireEvent.changeText(screen.getByLabelText('Discount INR for Default variant'), '50');
  expect(screen.getByText(/Estimated price after discount: .*150\.00/)).toBeOnTheScreen();

  await fireEvent.press(screen.getByRole('radio', { name: 'None discount for Default variant' }));
  expect(screen.queryByText(/Estimated price/)).toBeNull();
  expect(latest.draft.rowFields['']!.discountKind).toBe('none');
});

it('shows format problems immediately and required messages only when revealed', async () => {
  const draft = draftWithOptions([{ name: 'Size', values: ['S', 'S'] }]);
  const view = await renderEditor({ initial: draft });
  await fireEvent.changeText(screen.getByLabelText('SKU for Size: S'), 'x'.repeat(65));
  expect(screen.getByText('Values within an option must be different.')).toBeOnTheScreen();
  expect(screen.getByText('Use a single-line SKU of up to 64 characters.')).toBeOnTheScreen();
  expect(screen.queryByText('Enter a price.')).toBeNull();

  await view.rerender(<Harness initial={draft} showErrors />);
  expect(screen.getByText('Enter a price.')).toBeOnTheScreen();
});

it('shows option and value messages and a combination problem on the row', async () => {
  await renderEditor({
    initial: draftWithOptions([
      { name: '', values: [''] },
      { name: 'A', values: ['x / B: y', 'x'] },
      { name: 'B', values: ['z', 'y / B: z'] },
    ]),
    showErrors: true,
  });
  expect(screen.getByText('Name this option or remove it.')).toBeOnTheScreen();
  expect(screen.getByText('Enter a value or remove it.')).toBeOnTheScreen();
  expect(screen.getAllByText('Each variant needs a different combination.')).toHaveLength(1);
});

it('shows a values-required message for an option with no values', async () => {
  const draft = draftWithOptions([{ name: 'Size', values: ['S'] }]);
  const option = draft.options[0]!;
  await renderEditor({
    initial: { ...draft, options: [{ ...option, values: [] }] },
    showErrors: true,
  });
  expect(screen.getByText('Add at least one value to this option.')).toBeOnTheScreen();
});

it('shows the over-limit banner instead of generating rows', async () => {
  await renderEditor({
    initial: draftWithOptions([
      { name: 'A', values: Array.from({ length: 11 }, (_, index) => `a${index}`) },
      { name: 'B', values: Array.from({ length: 10 }, (_, index) => `b${index}`) },
    ]),
  });
  expect(
    screen.getAllByText('These options make more than 100 variants. Remove a value or an option.')
      .length
  ).toBeGreaterThan(0);
  expect(screen.queryByLabelText(/^Price for /)).toBeNull();
});

it('shows the option limit message and disables adding at eight options', async () => {
  let draft = createEmptyProductDraft();
  for (let count = 0; count < 8; count += 1) {
    draft = productDraftReducer(draft, { type: 'addOption' });
  }
  await renderEditor({
    initial: {
      ...draft,
      options: [...draft.options, { id: 'o99', name: 'Ninth', values: [{ id: 'v99', text: 'x' }] }],
    },
  });
  expect(screen.getByText('Use at most 8 options.')).toBeOnTheScreen();
  expect(screen.getByRole('button', { name: 'Add option' })).toBeDisabled();
});

it('disables every control while disabled', async () => {
  await renderEditor({
    initial: draftWithOptions([{ name: 'Size', values: ['S'] }]),
    disabled: true,
  });
  expect(screen.getByRole('button', { name: 'Add option' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Add value to Size' })).toBeDisabled();
  expect(screen.getByLabelText('Option 1 name').props.editable).toBe(false);
  expect(screen.getByLabelText('Price for Size: S').props.editable).toBe(false);
  expect(screen.getByRole('radio', { name: 'Flat discount for Size: S' })).toBeDisabled();
});

it('feeds the same draft to the request builder', async () => {
  await renderEditor({ initial: draftWithOptions([{ name: 'Size', values: ['S'] }]) });
  await fireEvent.changeText(screen.getByLabelText('Price for Size: S'), '10');
  await fireEvent.changeText(screen.getByLabelText('SKU for Size: S'), 'TEST-S');
  const named = productDraftReducer(latest.draft, {
    type: 'setProductField',
    field: 'name',
    value: 'TEST-ONLY Tee',
  });
  expect(evaluateProductDraft(named).body).toEqual({
    name: 'TEST-ONLY Tee',
    variants: [{ sku: 'TEST-S', regularPriceMinor: 1000, options: [{ name: 'Size', value: 'S' }] }],
  });
});

it('shows the given currency in the price label', async () => {
  await renderEditor({ currency: 'USD' });
  expect(screen.getByText(/Price \(USD\)/)).toBeOnTheScreen();
});

it('ignores an old input callback once controls are disabled or their instance is unmounted', async () => {
  const view = await renderEditor();
  const staleChange = screen.getByLabelText('Price for Default variant').props.onChangeText as (
    value: string
  ) => void;
  await view.rerender(<Harness disabled />);
  await act(() => staleChange('199'));
  expect(latest.draft.rowFields['']).toBeUndefined();
  await view.rerender(<Harness />);
  await fireEvent.changeText(screen.getByLabelText('Price for Default variant'), '100');
  expect(latest.draft.rowFields['']!.regularPrice).toBe('100');
  await view.unmount();
  await act(() => staleChange('0'));
  expect(latest.draft.rowFields['']!.regularPrice).toBe('100');
});
