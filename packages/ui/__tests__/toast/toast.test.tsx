import { fireEvent, render, screen } from '@testing-library/react-native';

import { Toast } from '../../src/toast';
import { TOAST_ANNOUNCEMENT_BY_TONE, TOAST_DISMISS_LABEL } from '../../src/toast/constants';
import type { ToastTone } from '../../src/toast/types';

describe('Toast', () => {
  it.each<[ToastTone]>([['success'], ['info'], ['warning']])(
    'announces the %s tone politely as text',
    async (tone) => {
      await render(<Toast message="Order saved" onDismiss={jest.fn()} tone={tone} />);

      const message = screen.getByLabelText('Order saved');
      expect(message.props.accessibilityLiveRegion).toBe('polite');
      expect(message.props.accessibilityRole).toBe('text');
    }
  );

  it('announces the destructive tone assertively as an alert', async () => {
    await render(<Toast message="Payment failed" onDismiss={jest.fn()} tone="destructive" />);

    const alert = screen.getByRole('alert', { name: 'Payment failed' });
    expect(alert).toBe(screen.getByLabelText('Payment failed'));
    expect(alert.props.accessibilityLiveRegion).toBe('assertive');
    expect(TOAST_ANNOUNCEMENT_BY_TONE.destructive.role).toBe('alert');
  });

  it('defaults to the info tone', async () => {
    await render(<Toast message="Heads up" onDismiss={jest.fn()} />);

    expect(screen.getByLabelText('Heads up').props.accessibilityLiveRegion).toBe('polite');
  });

  it('calls onDismiss from the 44pt dismiss button', async () => {
    const onDismiss = jest.fn();

    await render(<Toast message="Order saved" onDismiss={onDismiss} />);
    const dismissButton = screen.getByRole('button', { name: TOAST_DISMISS_LABEL });
    await fireEvent.press(dismissButton);

    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(dismissButton.props.className).toContain('size-11');
  });

  it('uses the caller dismissLabel for the dismiss button', async () => {
    await render(
      <Toast dismissLabel="Close order message" message="Order saved" onDismiss={jest.fn()} />
    );

    expect(screen.getByRole('button', { name: 'Close order message' })).toBeOnTheScreen();
  });
});
