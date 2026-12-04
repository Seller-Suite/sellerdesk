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

  it('reads the clock on each tick so a delayed tick shows the true time left', async () => {
    const { result } = await renderHook(() => useCountdown(30));

    // The clock moves past the expiry without any timer firing, as when a browser throttles background timers.
    await act(async () => {
      jest.setSystemTime(Date.now() + 60_000);
    });
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });

    expect(result.current.remainingSeconds).toBe(0);
    expect(result.current.isRunning).toBe(false);
  });

  it('rounds the time left up to whole seconds after a delayed tick', async () => {
    const { result } = await renderHook(() => useCountdown(60));

    // 21.5 seconds have passed by the time the next tick runs, leaving 38.5 seconds, which shows as 39.
    await act(async () => {
      jest.setSystemTime(Date.now() + 20_500);
    });
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });

    expect(result.current.remainingSeconds).toBe(39);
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
