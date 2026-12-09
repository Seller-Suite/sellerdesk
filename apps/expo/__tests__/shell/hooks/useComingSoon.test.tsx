import { useComingSoon } from '@/shell/hooks/useComingSoon';
import { type ShowToastOptions, useToast } from '@repo/ui';
import { renderHook } from '@testing-library/react-native';

// Replaces only the toast hook, so the test can read what the coming-soon helper asks the toast to show.
jest.mock('@repo/ui', () => ({
  ...jest.requireActual('@repo/ui'),
  useToast: jest.fn(),
}));

const showToast = jest.fn<string, [ShowToastOptions]>(() => 'toast-1');

describe('useComingSoon', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(useToast).mockReturnValue({ showToast, dismissToast: jest.fn() });
  });

  it('shows the message as an info toast when the returned function is called', async () => {
    const { result } = await renderHook(() => useComingSoon());

    result.current('Notifications are coming soon.');

    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith({
      message: 'Notifications are coming soon.',
      tone: 'info',
    });
  });

  it('shows nothing until the returned function is called', async () => {
    await renderHook(() => useComingSoon());

    expect(showToast).not.toHaveBeenCalled();
  });

  it('shows each call with its own message', async () => {
    const { result } = await renderHook(() => useComingSoon());

    result.current('Notifications are coming soon.');
    result.current('Connecting Messenger is coming soon.');

    expect(showToast).toHaveBeenNthCalledWith(1, {
      message: 'Notifications are coming soon.',
      tone: 'info',
    });
    expect(showToast).toHaveBeenNthCalledWith(2, {
      message: 'Connecting Messenger is coming soon.',
      tone: 'info',
    });
  });
});
