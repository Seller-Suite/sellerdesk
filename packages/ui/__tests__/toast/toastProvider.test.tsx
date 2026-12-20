import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { Button } from '../../src/button';
import { TOAST_DEFAULT_DURATION_MS, TOAST_DISMISS_LABEL } from '../../src/toast/constants';
import { ToastProvider, useToast } from '../../src/toast';
import type { ShowToastOptions } from '../../src/toast/types';

type HarnessProps = {
  onShown?: (id: string) => void;
  options?: ShowToastOptions;
};

// Renders a Show button that calls showToast with the given options and reports the returned id.
function ToastHarness({ onShown, options = { message: 'Order saved' } }: HarnessProps) {
  const { showToast } = useToast();

  return (
    <Button
      label="Show toast"
      onPress={() => {
        const id = showToast(options);
        onShown?.(id);
      }}
    />
  );
}

// Calls useToast outside any provider, to check that the hook refuses to run without one.
function ToastOutsideProvider() {
  useToast();
  return null;
}

// Shows a toast through the harness button; fake timers are used so auto-dismiss can be advanced.
async function showToastThroughHarness(
  options?: ShowToastOptions,
  onShown?: HarnessProps['onShown']
) {
  await render(
    <ToastProvider>
      <ToastHarness onShown={onShown} options={options} />
    </ToastProvider>
  );
  await fireEvent.press(screen.getByRole('button', { name: 'Show toast' }));
}

describe('ToastProvider', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('shows the toast message when showToast is called', async () => {
    await showToastThroughHarness();

    expect(screen.getByText('Order saved')).toBeOnTheScreen();
    expect(screen.getByLabelText('Order saved')).toBeOnTheScreen();
  });

  it('returns a toast id from showToast', async () => {
    const onShown = jest.fn();

    await showToastThroughHarness(undefined, onShown);

    expect(onShown).toHaveBeenCalledWith(expect.stringMatching(/^toast-\d+$/));
  });

  it('auto-dismisses after the default duration', async () => {
    await showToastThroughHarness();

    await act(async () => {
      jest.advanceTimersByTime(TOAST_DEFAULT_DURATION_MS - 1);
    });
    expect(screen.getByText('Order saved')).toBeOnTheScreen();

    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    expect(screen.queryByText('Order saved')).toBeNull();
  });

  it('uses the durationMs given to showToast', async () => {
    await showToastThroughHarness({ durationMs: 1000, message: 'Saved quickly' });

    await act(async () => {
      jest.advanceTimersByTime(1000);
    });

    expect(screen.queryByText('Saved quickly')).toBeNull();
  });

  it('removes a toast when its dismiss button is pressed, and cancels its timer', async () => {
    const clearTimer = jest.spyOn(globalThis, 'clearTimeout');
    await showToastThroughHarness();

    await fireEvent.press(screen.getByRole('button', { name: TOAST_DISMISS_LABEL }));

    expect(screen.queryByText('Order saved')).toBeNull();
    expect(clearTimer).toHaveBeenCalled();
  });

  it('shows several toasts at once and dismisses each on its own', async () => {
    await showToastThroughHarness({ durationMs: 10_000, message: 'Stacked' });
    await fireEvent.press(screen.getByRole('button', { name: 'Show toast' }));

    const [firstDismissButton] = screen.getAllByRole('button', { name: TOAST_DISMISS_LABEL });
    expect(screen.getAllByText('Stacked')).toHaveLength(2);
    if (!firstDismissButton) throw new Error('Expected a dismiss button for each stacked toast');

    await fireEvent.press(firstDismissButton);

    expect(screen.getAllByText('Stacked')).toHaveLength(1);
  });

  it('clears pending auto-dismiss timers when the provider unmounts', async () => {
    const view = await render(
      <ToastProvider>
        <ToastHarness />
      </ToastProvider>
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Show toast' }));
    const clearTimer = jest.spyOn(globalThis, 'clearTimeout');

    await view.unmount();

    expect(clearTimer).toHaveBeenCalled();
  });

  it('lifts the toasts by the bottom offset so they clear a floating bar', async () => {
    await render(
      <ToastProvider bottomOffset={80}>
        <ToastHarness />
      </ToastProvider>
    );

    await fireEvent.press(screen.getByRole('button', { name: 'Show toast' }));

    const toastTree = JSON.stringify(screen.toJSON());
    expect(toastTree).toContain('"marginBottom":80');
  });

  it('throws when useToast is used outside a ToastProvider', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(render(<ToastOutsideProvider />)).rejects.toThrow(
      'useToast must be used inside a ToastProvider.'
    );
  });
});
