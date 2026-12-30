import { renderHook } from '@testing-library/react-native';
import { Platform } from 'react-native';

import { useUnsavedChangesGuard } from '@/settings/hooks';

jest.mock('@repo/api-client', () => ({ useApiClient: () => ({}) }));

describe('useUnsavedChangesGuard', () => {
  const originalOs = Platform.OS;
  const originalWindow = (globalThis as { window?: unknown }).window;
  const addEventListener = jest.fn();
  const removeEventListener = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    (globalThis as { window?: unknown }).window = { addEventListener, removeEventListener };
  });

  afterEach(() => {
    Platform.OS = originalOs;
    (globalThis as { window?: unknown }).window = originalWindow;
  });

  it('warns on the web only while there are unsaved edits, and removes the listener afterwards', async () => {
    Platform.OS = 'web';
    const { rerender, unmount } = await renderHook(
      ({ dirty }: { dirty: boolean }) => useUnsavedChangesGuard(dirty),
      { initialProps: { dirty: false } }
    );
    expect(addEventListener).not.toHaveBeenCalled();

    await rerender({ dirty: true });
    expect(addEventListener).toHaveBeenCalledWith('beforeunload', expect.any(Function));
    const handler = addEventListener.mock.calls[0]?.[1] as (event: {
      preventDefault: () => void;
    }) => void;
    const event = { preventDefault: jest.fn() };
    handler(event);
    expect(event.preventDefault).toHaveBeenCalled();

    await unmount();
    expect(removeEventListener).toHaveBeenCalledWith('beforeunload', handler);
  });

  it('does nothing on native', async () => {
    Platform.OS = 'ios';
    await renderHook(() => useUnsavedChangesGuard(true));
    expect(addEventListener).not.toHaveBeenCalled();
  });
});
