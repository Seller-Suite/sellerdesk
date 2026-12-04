import { fireEvent, render, screen } from '@testing-library/react-native';

import { ResendCodeControl } from '../../../src/components/resendCodeControl';
import type { Countdown } from '../../../src/hooks/useCountdown';

/** Builds a countdown value for the control without running real timers. */
function buildCountdown(remainingSeconds: number): Countdown {
  return { remainingSeconds, isRunning: remainingSeconds > 0, restart: jest.fn() };
}

describe('ResendCodeControl', () => {
  it('shows the remaining cooldown while a new code is not yet allowed', async () => {
    await render(<ResendCodeControl countdown={buildCountdown(30)} onResend={jest.fn()} />);

    expect(screen.getByText('Resend code in 00:30')).toBeOnTheScreen();
    expect(screen.queryByRole('link', { name: 'Resend code' })).toBeNull();
  });

  it('offers a Resend link once the cooldown has ended and calls it when pressed', async () => {
    const onResend = jest.fn();
    await render(<ResendCodeControl countdown={buildCountdown(0)} onResend={onResend} />);

    await fireEvent.press(screen.getByRole('link', { name: 'Resend code' }));
    expect(onResend).toHaveBeenCalledTimes(1);
  });

  it('disables the Resend link while a resend request is in flight', async () => {
    await render(<ResendCodeControl countdown={buildCountdown(0)} disabled onResend={jest.fn()} />);

    expect(screen.getByRole('link', { name: 'Resend code' })).toHaveProp('accessibilityState', {
      disabled: true,
    });
  });
});
