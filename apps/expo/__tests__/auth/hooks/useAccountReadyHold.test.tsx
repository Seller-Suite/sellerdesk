import { act, renderHook } from '@testing-library/react-native';

import { holdAccountReady, releaseAccountReadyHold } from '@/auth/accountReadyHold';
import { useAccountReadyHold } from '@/auth/hooks/useAccountReadyHold';

describe('useAccountReadyHold', () => {
  afterEach(() => {
    releaseAccountReadyHold();
  });

  it('reports the hold and re-renders when it changes', async () => {
    const { result } = await renderHook(() => useAccountReadyHold());
    expect(result.current).toBe(false);

    await act(async () => {
      holdAccountReady();
    });
    expect(result.current).toBe(true);

    await act(async () => {
      releaseAccountReadyHold();
    });
    expect(result.current).toBe(false);
  });
});
