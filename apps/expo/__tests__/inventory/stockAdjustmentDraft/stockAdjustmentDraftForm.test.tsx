import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { ThemeModeProvider } from '@repo/ui';
import type { ReactElement } from 'react';

import {
  STOCK_ADJUSTMENT_COPY,
  STOCK_ADJUSTMENT_MESSAGES,
} from '@/inventory/stockAdjustmentDraft/constants';
import {
  StockAdjustmentDraftForm,
  type StockAdjustmentDraftFormProps,
} from '@/inventory/stockAdjustmentDraft/stockAdjustmentDraftForm';
import { createStockAdjustmentPermissionKey } from '@/inventory/stockAdjustmentDraft/utils';
import type { StockAdjustmentDraftResult } from '@/inventory/stockAdjustmentDraft/types';

const scopeA = {
  userId: 'user-a',
  sessionId: 'session-a',
  openId: 'opening-a',
  workspaceId: '264442ff-4708-4ce5-84f6-999c19cc06d8',
  variantId: 'a69fe78d-94fe-4d1f-a6aa-e04712433bd8',
};

/** Stock tagged with the scope it was read for. */
const permissions = ['products.read', 'products.write'];
const variantLabel = 'TEST-ONLY Product / TEST-ONLY Blue';
function stockFor(
  scope: typeof scopeA,
  onHand: number,
  reserved: number,
  version = 1,
  allowed = permissions
) {
  return {
    ...scope,
    onHand,
    reserved,
    available: onHand - reserved,
    version,
    permissionKey: createStockAdjustmentPermissionKey(allowed),
    variantLabel,
  };
}

const baseProps: StockAdjustmentDraftFormProps = {
  scope: scopeA,
  stock: stockFor(scopeA, 10, 4),
  permissions,
};

/** Renders inside the theme provider the primitives need. */
function wrap(element: ReactElement) {
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      {element}
    </ThemeModeProvider>
  );
}

/** Renders the form and returns a rerender that keeps the same provider. */
async function renderForm(props: Partial<StockAdjustmentDraftFormProps> = {}) {
  const onDraftChange = jest.fn();
  const merged = { ...baseProps, onDraftChange, ...props };
  const view = await render(wrap(<StockAdjustmentDraftForm {...merged} />));
  return {
    onDraftChange,
    unmount: async () => view.unmount(),
    rerenderWith: async (next: Partial<StockAdjustmentDraftFormProps>) =>
      await view.rerender(wrap(<StockAdjustmentDraftForm {...merged} {...next} />)),
  };
}

/** The most recent validation result the form reported. */
function lastResult(onDraftChange: jest.Mock): StockAdjustmentDraftResult {
  return onDraftChange.mock.calls.at(-1)![0];
}

const quantityInput = () => screen.getByTestId('stockAdjustmentQuantityInput');
const reasonInput = () => screen.getByTestId('stockAdjustmentReasonInput');

describe('StockAdjustmentDraftForm', () => {
  const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(() => {
    throw new Error('the draft form must not use the network');
  });

  afterEach(() => {
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('starts empty with real current stock, one quantity field and a required reason field', async () => {
    const { onDraftChange } = await renderForm();
    expect(screen.getByText(variantLabel)).toBeTruthy();
    expect(screen.getByText(STOCK_ADJUSTMENT_COPY.DRAFT_NOTICE)).toBeTruthy();
    expect(screen.getByLabelText(/^Quantity change/)).toBeTruthy();
    expect(screen.getByLabelText(/^Reason/)).toBeTruthy();
    expect(screen.getByLabelText('On hand, before 10, after not available')).toBeTruthy();
    expect(screen.getByLabelText('Reserved, before 4, after not available')).toBeTruthy();
    expect(screen.getByLabelText('Available, before 6, after not available')).toBeTruthy();
    expect(quantityInput().props.value).toBe('');
    expect(reasonInput().props.value).toBe('');
    expect(screen.queryByText(STOCK_ADJUSTMENT_MESSAGES.QUANTITY_REQUIRED)).toBeNull();
    expect(screen.queryByText(STOCK_ADJUSTMENT_MESSAGES.REASON_REQUIRED)).toBeNull();
    expect(lastResult(onDraftChange).input).toBeNull();
  });

  it('has no operation radios, dropdowns, buttons or submit', async () => {
    await renderForm();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    expect(screen.queryAllByRole('combobox')).toHaveLength(0);
  });

  it('names how much can be removed given the reserved stock', async () => {
    await renderForm();
    expect(screen.getByText(/Up to 6 can be removed; 4 is reserved for orders\./)).toBeTruthy();
  });

  it('previews the actual after-stock for a signed quantity', async () => {
    await renderForm();
    await fireEvent.changeText(quantityInput(), '+5');
    expect(screen.getByLabelText('On hand, before 10, after 15')).toBeTruthy();
    expect(screen.getByLabelText('Reserved, before 4, after 4')).toBeTruthy();
    expect(screen.getByLabelText('Available, before 6, after 11')).toBeTruthy();
    await fireEvent.changeText(quantityInput(), '-6');
    expect(screen.getByLabelText('On hand, before 10, after 4')).toBeTruthy();
    expect(screen.getByLabelText('Available, before 6, after 0')).toBeTruthy();
  });

  it('refuses a removal into reserved stock and shows no after-stock', async () => {
    await renderForm();
    await fireEvent.changeText(quantityInput(), '-7');
    expect(screen.getByText(STOCK_ADJUSTMENT_MESSAGES.STOCK_BELOW_RESERVED)).toBeTruthy();
    expect(screen.getByLabelText('On hand, before 10, after not available')).toBeTruthy();
  });

  it.each([
    ['0', STOCK_ADJUSTMENT_MESSAGES.QUANTITY_NONZERO],
    ['1.5', STOCK_ADJUSTMENT_MESSAGES.QUANTITY_WHOLE_NUMBER],
    ['99999999999', STOCK_ADJUSTMENT_MESSAGES.QUANTITY_OUT_OF_RANGE],
  ])('explains an invalid quantity %j', async (text, message) => {
    await renderForm();
    await fireEvent.changeText(quantityInput(), text);
    expect(screen.getByText(message)).toBeTruthy();
  });

  it('requires the reason and does not invent one', async () => {
    const { onDraftChange } = await renderForm();
    await fireEvent.changeText(quantityInput(), '5');
    expect(screen.queryByText(STOCK_ADJUSTMENT_MESSAGES.REASON_REQUIRED)).toBeNull();
    await fireEvent(reasonInput(), 'blur');
    expect(screen.getByText(STOCK_ADJUSTMENT_MESSAGES.REASON_REQUIRED)).toBeTruthy();
    expect(reasonInput().props.value).toBe('');
    expect(lastResult(onDraftChange).input).toBeNull();
  });

  it('shows the required quantity message after the seller leaves the field empty', async () => {
    await renderForm();
    await fireEvent(quantityInput(), 'blur');
    expect(screen.getByText(STOCK_ADJUSTMENT_MESSAGES.QUANTITY_REQUIRED)).toBeTruthy();
  });

  it('rejects contact details in the reason', async () => {
    await renderForm();
    await fireEvent.changeText(reasonInput(), 'call 98765 43210');
    expect(screen.getByText(STOCK_ADJUSTMENT_MESSAGES.REASON_NO_CONTACT_DETAILS)).toBeTruthy();
  });

  it('reports the validated quantity and trimmed reason once the draft is complete', async () => {
    const { onDraftChange } = await renderForm();
    await fireEvent.changeText(quantityInput(), '-3');
    await fireEvent.changeText(reasonInput(), '  Damaged in transit ');
    expect(lastResult(onDraftChange)).toMatchObject({
      variantId: 'a69fe78d-94fe-4d1f-a6aa-e04712433bd8',
      unavailable: null,
      errors: {},
      input: { quantity: -3, reason: 'Damaged in transit' },
    });
  });

  it('recomputes the preview when the same variant gets fresh stock and keeps the draft', async () => {
    const { rerenderWith } = await renderForm();
    await fireEvent.changeText(quantityInput(), '-3');
    await rerenderWith({ stock: stockFor(scopeA, 20, 4, 2) });
    expect(quantityInput().props.value).toBe('-3');
    expect(screen.getByLabelText('On hand, before 20, after 17')).toBeTruthy();
  });

  it('now blocks a draft that fresh stock has made unsafe', async () => {
    const { rerenderWith } = await renderForm();
    await fireEvent.changeText(quantityInput(), '-6');
    await rerenderWith({ stock: stockFor(scopeA, 8, 4, 2) });
    expect(screen.getByText(STOCK_ADJUSTMENT_MESSAGES.STOCK_BELOW_RESERVED)).toBeTruthy();
  });

  it.each([
    [
      'variant',
      {
        scope: { ...scopeA, variantId: '4c5162e0-fe7a-4637-a6cb-09c135279df4' },
        stock: stockFor({ ...scopeA, variantId: '4c5162e0-fe7a-4637-a6cb-09c135279df4' }, 3, 0),
      },
    ],
    [
      'workspace',
      {
        scope: { ...scopeA, workspaceId: 'ca503747-30e6-4bf0-a788-f578e74c2ddf' },
        stock: stockFor({ ...scopeA, workspaceId: 'ca503747-30e6-4bf0-a788-f578e74c2ddf' }, 3, 0),
      },
    ],
    [
      'user',
      {
        scope: { ...scopeA, userId: 'user-b' },
        stock: stockFor({ ...scopeA, userId: 'user-b' }, 3, 0),
      },
    ],
  ])('discards the quantity and reason when the %s changes', async (_name, next) => {
    const { onDraftChange, rerenderWith } = await renderForm();
    await fireEvent.changeText(quantityInput(), '-3');
    await fireEvent.changeText(reasonInput(), 'Damaged');
    expect(lastResult(onDraftChange).input).not.toBeNull();
    await rerenderWith(next);
    expect(quantityInput().props.value).toBe('');
    expect(reasonInput().props.value).toBe('');
    expect(screen.queryByDisplayValue('Damaged')).toBeNull();
    expect(lastResult(onDraftChange).input).toBeNull();
    expect(screen.getByLabelText('On hand, before 3, after not available')).toBeTruthy();
  });

  it.each([
    ['variant', { ...scopeA, variantId: '4c5162e0-fe7a-4637-a6cb-09c135279df4' }],
    ['workspace', { ...scopeA, workspaceId: 'ca503747-30e6-4bf0-a788-f578e74c2ddf' }],
    ['user', { ...scopeA, userId: 'user-b' }],
  ])(
    'never shows the old stock once the %s changes but the stock has not reloaded',
    async (_name, scope) => {
      const { onDraftChange, rerenderWith } = await renderForm();
      await fireEvent.changeText(quantityInput(), '-3');
      await fireEvent.changeText(reasonInput(), 'Damaged');
      await rerenderWith({ scope });
      expect(screen.getByText(STOCK_ADJUSTMENT_COPY.STOCK_UNAVAILABLE)).toBeTruthy();
      expect(screen.queryByTestId('stockAdjustmentPreview')).toBeNull();
      expect(screen.queryByLabelText(/On hand/)).toBeNull();
      expect(quantityInput().props.value).toBe('');
      expect(reasonInput().props.value).toBe('');
      expect(lastResult(onDraftChange)).toMatchObject({
        unavailable: 'stockUnavailable',
        before: null,
        preview: null,
        input: null,
      });
    }
  );

  it('shows no stock and locks the fields when the stock belongs to another variant', async () => {
    const { onDraftChange } = await renderForm({
      stock: stockFor({ ...scopeA, variantId: '5a392fc8-43a9-4c6a-a246-323219c3e54d' }, 99, 0),
    });
    expect(screen.getByText(STOCK_ADJUSTMENT_COPY.STOCK_UNAVAILABLE)).toBeTruthy();
    expect(screen.queryByTestId('stockAdjustmentPreview')).toBeNull();
    expect(screen.queryByText(/99/)).toBeNull();
    expect(quantityInput().props.editable).toBe(false);
    expect(reasonInput().props.editable).toBe(false);
    expect(lastResult(onDraftChange).unavailable).toBe('stockUnavailable');
  });

  it.each([
    ['missing', undefined],
    ['invalid', stockFor(scopeA, 2, 5)],
  ])('locks the fields when stock is %s', async (_name, stock) => {
    await renderForm({ stock });
    expect(screen.getByText(STOCK_ADJUSTMENT_COPY.STOCK_UNAVAILABLE)).toBeTruthy();
    expect(screen.queryByTestId('stockAdjustmentPreview')).toBeNull();
  });

  it('shows no fields without permission and clears a draft when permission is lost', async () => {
    const { onDraftChange, rerenderWith } = await renderForm();
    await fireEvent.changeText(quantityInput(), '5');
    await fireEvent.changeText(reasonInput(), 'Count');
    await rerenderWith({ permissions: ['products.read'] });
    expect(screen.getByText(STOCK_ADJUSTMENT_COPY.NO_PERMISSION)).toBeTruthy();
    expect(screen.queryByTestId('stockAdjustmentQuantityInput')).toBeNull();
    expect(lastResult(onDraftChange)).toMatchObject({ unavailable: 'noPermission', input: null });
    await rerenderWith({ permissions: ['products.read', 'products.write'] });
    expect(quantityInput().props.value).toBe('');
    expect(reasonInput().props.value).toBe('');
  });

  it('works without an onDraftChange callback or a variant label', async () => {
    await render(
      wrap(
        <StockAdjustmentDraftForm
          {...baseProps}
          stock={{ ...baseProps.stock!, variantLabel: undefined }}
        />
      )
    );
    await fireEvent.changeText(quantityInput(), '2');
    expect(screen.getByLabelText('On hand, before 10, after 12')).toBeTruthy();
  });
});

describe('current opening and stale input callbacks', () => {
  it('rejects old stock and retained input events after session A to B to A and a new open id', async () => {
    const { onDraftChange, rerenderWith } = await renderForm();
    await fireEvent.changeText(quantityInput(), '5');
    await fireEvent.changeText(reasonInput(), 'Sensitive previous draft');
    const oldQuantity = quantityInput().props.onChangeText;
    const oldReason = reasonInput().props.onChangeText;
    const next = { ...scopeA, sessionId: 'session-b', openId: 'opening-b' };
    await rerenderWith({ scope: next });
    expect(screen.getByText(STOCK_ADJUSTMENT_COPY.STOCK_UNAVAILABLE)).toBeTruthy();
    expect(screen.queryByDisplayValue('Sensitive previous draft')).toBeNull();
    expect(screen.queryByText(variantLabel)).toBeNull();
    await rerenderWith({ scope: next, stock: stockFor(next, 20, 2) });
    const reopened = { ...scopeA, openId: 'opening-c' };
    await rerenderWith({ scope: reopened, stock: stockFor(reopened, 20, 2) });
    await act(() => {
      oldQuantity('2');
      oldReason('Retained callback must not restore');
    });
    expect(quantityInput().props.value).toBe('');
    expect(reasonInput().props.value).toBe('');
    expect(lastResult(onDraftChange)).toMatchObject({ scope: reopened, input: null });
    await fireEvent.changeText(quantityInput(), '2');
    await fireEvent.changeText(reasonInput(), 'Fresh recount');
    expect(lastResult(onDraftChange)).toMatchObject({
      scope: reopened,
      input: { quantity: 2, reason: 'Fresh recount' },
    });
  });

  it('clears fields and invalidates a ready draft when stock disappears and later returns', async () => {
    const { rerenderWith, onDraftChange } = await renderForm();
    await fireEvent.changeText(quantityInput(), '5');
    await fireEvent.changeText(reasonInput(), 'Previous draft');
    const oldReason = reasonInput().props.onChangeText;
    await rerenderWith({ stock: undefined });
    expect(reasonInput().props.value).toBe('');
    expect(lastResult(onDraftChange)).toMatchObject({
      unavailable: 'stockUnavailable',
      input: null,
    });
    await act(() => oldReason('Retained reason'));
    await rerenderWith({ stock: stockFor(scopeA, 20, 4, 2) });
    expect(quantityInput().props.value).toBe('');
    expect(reasonInput().props.value).toBe('');
    expect(lastResult(onDraftChange)).toMatchObject({ stockVersion: 2, input: null });
  });

  it('refuses a regressed stock version and conflicting counts at the same version', async () => {
    const { rerenderWith, onDraftChange } = await renderForm({ stock: stockFor(scopeA, 10, 4, 3) });
    await fireEvent.changeText(quantityInput(), '5');
    await fireEvent.changeText(reasonInput(), 'Previous draft');
    await rerenderWith({ stock: stockFor(scopeA, 30, 4, 2) });
    expect(screen.getByText(STOCK_ADJUSTMENT_COPY.STOCK_UNAVAILABLE)).toBeTruthy();
    expect(lastResult(onDraftChange).input).toBeNull();
    await rerenderWith({ stock: stockFor(scopeA, 999, 4, 3) });
    expect(screen.getByText(STOCK_ADJUSTMENT_COPY.STOCK_UNAVAILABLE)).toBeTruthy();
    expect(screen.queryByText('999')).toBeNull();
    await rerenderWith({ stock: stockFor(scopeA, 30, 4, 4) });
    expect(quantityInput().props.value).toBe('');
    expect(lastResult(onDraftChange).stockVersion).toBe(4);
  });

  it('resets on permission set change even when write remains, and refuses old permission-tagged stock', async () => {
    const { rerenderWith, onDraftChange } = await renderForm();
    await fireEvent.changeText(quantityInput(), '5');
    await fireEvent.changeText(reasonInput(), 'Previous draft');
    const freshPermissions = [...permissions, 'orders.read'];
    await rerenderWith({ permissions: freshPermissions });
    expect(lastResult(onDraftChange)).toMatchObject({
      unavailable: 'stockUnavailable',
      input: null,
    });
    await rerenderWith({
      permissions: freshPermissions,
      stock: stockFor(scopeA, 20, 4, 2, freshPermissions),
    });
    expect(quantityInput().props.value).toBe('');
    expect(reasonInput().props.value).toBe('');
  });

  it('does not preview with a write-only permission claim and invalidates the scoped result on close', async () => {
    const denied = await renderForm({ permissions: ['products.write'] });
    expect(screen.getByText(STOCK_ADJUSTMENT_COPY.NO_PERMISSION)).toBeTruthy();
    await denied.unmount();
    const { unmount, onDraftChange } = await renderForm();
    await fireEvent.changeText(quantityInput(), '5');
    await fireEvent.changeText(reasonInput(), 'Recount');
    expect(lastResult(onDraftChange).input).not.toBeNull();
    await unmount();
    expect(lastResult(onDraftChange)).toMatchObject({
      scope: scopeA,
      unavailable: 'scopeClosed',
      input: null,
      preview: null,
      before: null,
      stockVersion: null,
    });
  });
});
