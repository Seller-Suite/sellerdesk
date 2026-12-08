import { fireEvent, render, screen } from '@testing-library/react-native';
import { Platform } from 'react-native';

import { Toast } from '../../src/toast';
import { TOAST_ANNOUNCEMENT_BY_TONE, TOAST_DISMISS_LABEL } from '../../src/toast/constants';
import type { ToastTone } from '../../src/toast/types';
import { queueIosAnnouncement } from '../../src/toast/utils';

// Replaces the iOS announcement queue with a mock, so these tests check only when a toast asks for an announcement.
jest.mock('../../src/toast/utils', () => ({ queueIosAnnouncement: jest.fn() }));

describe('Toast', () => {
  let platformReplacement: { restore: () => void } | undefined;

  afterEach(() => {
    platformReplacement?.restore();
    platformReplacement = undefined;
    jest.mocked(queueIosAnnouncement).mockClear();
  });

  it('queues its message for VoiceOver on iOS, where live regions are not announced', async () => {
    platformReplacement = jest.replaceProperty(Platform, 'OS', 'ios');

    await render(<Toast message="Order saved" onDismiss={jest.fn()} />);

    expect(queueIosAnnouncement).toHaveBeenCalledTimes(1);
    expect(queueIosAnnouncement).toHaveBeenCalledWith('Order saved');
  });

  it.each(['android', 'web'] as const)('does not queue an iOS announcement on %s', async (os) => {
    platformReplacement = jest.replaceProperty(Platform, 'OS', os);

    await render(<Toast message="Order saved" onDismiss={jest.fn()} />);

    expect(queueIosAnnouncement).not.toHaveBeenCalled();
  });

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
