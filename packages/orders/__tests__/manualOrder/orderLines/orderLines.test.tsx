import { Box, Button, Text } from '@repo/ui';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { ReactElement } from 'react';

import { ORDER_LINES_COPY as copy } from '../../../src/manualOrder/orderLines/constants';
import { ManualOrderLinesEditor } from '../../../src/manualOrder/orderLines/orderLinesEditor';
import { ManualOrderLinesSession } from '../../../src/manualOrder/orderLines/orderLinesSession';
import type {
  DraftOrderLinesController,
  DraftVariantSelection,
  ManualOrderLinesSessionProps,
} from '../../../src/manualOrder/orderLines/types';

const ID = (digit: string) =>
  `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(12)}`;
const SCOPE = {
  userId: ID('1'),
  workspaceId: ID('2'),
  permissions: ['orders.create', 'products.read'] as const,
};
const VARIANT: DraftVariantSelection = {
  variantId: ID('3'),
  variant: {
    id: ID('3'),
    productId: ID('4'),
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
  },
};
const OTHER: DraftVariantSelection = {
  variantId: ID('5'),
  variant: {
    ...VARIANT.variant,
    id: ID('5'),
    productName: 'Linen shirt',
    sku: null,
    label: null,
    currency: 'USD',
  },
};
const LOWER: DraftVariantSelection = {
  ...VARIANT,
  variant: { ...VARIANT.variant, onHand: 1, reserved: 0, available: 1, version: 3 },
};

/** Provides controls standing in for the separate product picker and close/reset action. */
function draftSession(
  overrides: Partial<Omit<ManualOrderLinesSessionProps, 'children'>> = {},
  capture?: (controller: DraftOrderLinesController) => void
): ReactElement {
  return (
    <ManualOrderLinesSession workspace={SCOPE} open {...overrides}>
      {(controller) => {
        capture?.(controller);
        return (
          <Box>
            <Button label="Select kurta" onPress={() => controller.select(VARIANT)} />
            <Button label="Select shirt" onPress={() => controller.select(OTHER)} />
            <Button label="Refresh kurta" onPress={() => controller.refresh(LOWER)} />
            <Button label="Reset draft" onPress={controller.reset} />
            <ManualOrderLinesEditor {...controller} />
            <Text testID="projection">
              {controller.projection.ok ? 'Valid fragments' : 'Incomplete draft'}
            </Text>
          </Box>
        );
      }}
    </ManualOrderLinesSession>
  );
}

describe('manual order lines editor and session', () => {
  it('renders real variant information and informational catalog price, edits quantities, and removes lines', async () => {
    await render(draftSession());
    expect(screen.getByText(copy.empty)).toBeOnTheScreen();
    expect(screen.getByText(copy.stockNote)).toBeOnTheScreen();
    expect(screen.getByText('Incomplete draft')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Select kurta'));
    expect(screen.getByText('Cotton kurta')).toBeOnTheScreen();
    expect(screen.getByText('Blue / M')).toBeOnTheScreen();
    expect(screen.getByText('SKU KUR-BL-M')).toBeOnTheScreen();
    expect(screen.getByText(`${copy.priceNote}: ₹249.00`)).toBeOnTheScreen();
    expect(screen.getByText('Last known available: 7')).toBeOnTheScreen();
    const quantityId = `draft-order-quantity-${VARIANT.variantId}`;
    expect(screen.getByTestId(quantityId)).toHaveProp('value', '1');
    await fireEvent.press(screen.getByText('Select kurta'));
    expect(screen.getByTestId(quantityId)).toHaveProp('value', '2');
    await fireEvent.changeText(screen.getByTestId(quantityId), '0');
    expect(screen.getByText(copy.quantityInvalid)).toBeOnTheScreen();
    expect(screen.getByText('Incomplete draft')).toBeOnTheScreen();
    await fireEvent.changeText(screen.getByTestId(quantityId), '3');
    expect(screen.getByTestId(quantityId)).toHaveProp('value', '3');
    expect(screen.getByText('Valid fragments')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Select shirt'));
    expect(screen.getByText('Linen shirt')).toBeOnTheScreen();
    expect(screen.getByText(copy.defaultVariant)).toBeOnTheScreen();
    expect(screen.getAllByText(/Catalog unit price/)).toHaveLength(1);
    await fireEvent.press(screen.getByTestId(`draft-order-remove-${VARIANT.variantId}`));
    expect(screen.queryByText('Cotton kurta')).toBeNull();
    expect(screen.getByText('Linen shirt')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Reset draft'));
    expect(screen.getByText(copy.empty)).toBeOnTheScreen();
  });

  it('shows an advisory shortage when stock changes, preserves quantity and lets the user reduce it', async () => {
    await render(draftSession());
    await fireEvent.press(screen.getByText('Select kurta'));
    const quantityId = `draft-order-quantity-${VARIANT.variantId}`;
    await fireEvent.changeText(screen.getByTestId(quantityId), '4');
    await fireEvent.press(screen.getByText('Refresh kurta'));
    expect(screen.getByTestId(quantityId)).toHaveProp('value', '4');
    expect(screen.getByText('Last known available: 1')).toBeOnTheScreen();
    expect(screen.getByTestId(`draft-order-stock-warning-${VARIANT.variantId}`)).toHaveTextContent(
      copy.stockLimit
    );
    await fireEvent.changeText(screen.getByTestId(quantityId), '5');
    expect(screen.getByTestId(quantityId)).toHaveProp('value', '4');
    expect(screen.getByTestId('draft-order-line-notice')).toHaveTextContent(copy.stockLimit);
    await fireEvent.changeText(screen.getByTestId(quantityId), '1');
    expect(screen.queryByTestId(`draft-order-stock-warning-${VARIANT.variantId}`)).toBeNull();
    expect(screen.getByText('Valid fragments')).toBeOnTheScreen();
  });

  it('clears draft lines on close/reopen, scope replacement and permission loss without reviving stale callbacks', async () => {
    let controller!: DraftOrderLinesController;
    const capture = (value: DraftOrderLinesController) => {
      controller = value;
    };
    const rendered = await render(draftSession({}, capture));
    await fireEvent.press(screen.getByText('Select kurta'));
    expect(screen.getByText('Cotton kurta')).toBeOnTheScreen();
    const old = controller;
    await rendered.rerender(draftSession({ open: false }, capture));
    expect(screen.queryByTestId('manual-order-lines-editor')).toBeNull();
    await rendered.rerender(draftSession({}, capture));
    expect(screen.getByText(copy.empty)).toBeOnTheScreen();
    await act(async () => old.select(VARIANT));
    expect(screen.getByText(copy.empty)).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Select shirt'));
    const second = controller;
    await rendered.rerender(
      draftSession({ workspace: { ...SCOPE, workspaceId: ID('6') } }, capture)
    );
    expect(screen.queryByText('Linen shirt')).toBeNull();
    await act(async () => second.select(OTHER));
    expect(screen.getByText(copy.empty)).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Select kurta'));
    await rendered.rerender(draftSession({ workspace: { ...SCOPE, userId: ID('7') } }, capture));
    expect(screen.queryByText('Cotton kurta')).toBeNull();
    await fireEvent.press(screen.getByText('Select kurta'));
    await rendered.rerender(
      draftSession({ workspace: { ...SCOPE, permissions: ['products.read'] } }, capture)
    );
    expect(screen.getByTestId('manual-order-lines-no-access')).toBeOnTheScreen();
    expect(screen.queryByText('Cotton kurta')).toBeNull();
  });

  it.each([
    { ...SCOPE, userId: '' },
    { ...SCOPE, workspaceId: '' },
    { ...SCOPE, permissions: ['orders.create'] as const },
    { ...SCOPE, permissions: ['products.read'] as const },
  ])('does not mount the draft editor for an incomplete or denied scope %j', async (workspace) => {
    const capture = jest.fn();
    await render(draftSession({ workspace }, capture));
    expect(screen.getByTestId('manual-order-lines-no-access')).toBeOnTheScreen();
    expect(capture).not.toHaveBeenCalled();
  });
});
