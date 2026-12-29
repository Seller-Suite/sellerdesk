import { fireEvent, render, screen } from '@testing-library/react-native';

import { OrderNotice } from '../../src/components/orderNotice';
import { ORDER_DETAIL_STRINGS } from '../../src/constants';
import type { OrderErrorView } from '../../src/types';

/** Builds a failed-request view with the given kind, message and field messages. */
function buildError(overrides: Partial<OrderErrorView> = {}): OrderErrorView {
  return { kind: 'validation', message: 'Check the form.', fields: {}, ...overrides };
}

describe('OrderNotice', () => {
  it('shows the message and each field message', async () => {
    await render(
      <OrderNotice
        error={buildError({ fields: { reference: 'Too long.', method: 'Pick one.' } })}
        testID="notice"
      />
    );

    expect(screen.getByText('Check the form.')).toBeOnTheScreen();
    expect(screen.getByText('Too long.')).toBeOnTheScreen();
    expect(screen.getByText('Pick one.')).toBeOnTheScreen();
  });

  it('offers no recovery when the screen gave it no action', async () => {
    await render(<OrderNotice error={buildError()} />);

    expect(screen.queryByText(ORDER_DETAIL_STRINGS.retryLabel)).toBeNull();
    expect(screen.queryByText(ORDER_DETAIL_STRINGS.reloadLabel)).toBeNull();
  });

  it('offers a retry and a reload only when each is given, and calls the one pressed', async () => {
    const onRetry = jest.fn();
    const onReload = jest.fn();
    await render(<OrderNotice error={buildError()} onReload={onReload} onRetry={onRetry} />);

    await fireEvent.press(screen.getByText(ORDER_DETAIL_STRINGS.retryLabel));
    await fireEvent.press(screen.getByText(ORDER_DETAIL_STRINGS.reloadLabel));

    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onReload).toHaveBeenCalledTimes(1);
  });
});
