import { act, renderHook } from '@testing-library/react-native';

import { useCountdown } from '../../src/hooks/useCountdown';

describe('useCountdown', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('ticks once per second and stops at zero', async () => {
    const { result } = await renderHook(() => useCountdown(2));
    expect(result.current.remainingSeconds).toBe(2);
    expect(result.current.isRunning).toBe(true);

    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    expect(result.current.remainingSeconds).toBe(1);

    await act(async () => {
      jest.advanceTimersByTime(5000);
    });
    expect(result.current.remainingSeconds).toBe(0);
    expect(result.current.isRunning).toBe(false);
  });

  it('starts stopped when the initial length is zero', async () => {
    const { result } = await renderHook(() => useCountdown(0));
    expect(result.current.isRunning).toBe(false);
  });

  it('restarts from the initial length or from an explicit length', async () => {
    const { result } = await renderHook(() => useCountdown(30));

    await act(async () => {
      jest.advanceTimersByTime(10_000);
    });
    expect(result.current.remainingSeconds).toBe(20);

    await act(async () => {
      result.current.restart();
    });
    expect(result.current.remainingSeconds).toBe(30);

    await act(async () => {
      result.current.restart(5);
    });
    expect(result.current.remainingSeconds).toBe(5);
  });

  it('clears its interval when it unmounts', async () => {
    const clearIntervalSpy = jest.spyOn(globalThis, 'clearInterval');
    const { unmount } = await renderHook(() => useCountdown(10));

    await unmount();
    expect(clearIntervalSpy).toHaveBeenCalled();
    clearIntervalSpy.mockRestore();
  });

  it('keeps a single interval when it is restarted while running', async () => {
    const { result } = await renderHook(() => useCountdown(10));

    await act(async () => {
      result.current.restart(20);
    });
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    expect(result.current.remainingSeconds).toBe(19);
  });
});
