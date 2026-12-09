import { act, renderHook } from '@testing-library/react-native';
import { AccessibilityInfo, type EmitterSubscription } from 'react-native';

import { useReducedMotion } from '../../src/hooks/useReducedMotion';

/** Builds a stand-in event subscription whose remove call can be asserted. */
function buildSubscription(remove = jest.fn()) {
  return { remove } as unknown as EmitterSubscription;
}

describe('useReducedMotion', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('reports the system setting once it is known and follows later changes', async () => {
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
    let notifyChange: (enabled: boolean) => void = () => undefined;
    jest.spyOn(AccessibilityInfo, 'addEventListener').mockImplementation((_event, handler) => {
      notifyChange = handler as unknown as (enabled: boolean) => void;
      return buildSubscription();
    });

    const { result } = await renderHook(() => useReducedMotion());
    expect(result.current).toBe(true);

    await act(async () => {
      notifyChange(false);
    });
    expect(result.current).toBe(false);
  });

  it('ignores an answer that arrives after the component unmounted', async () => {
    let resolveSetting: (enabled: boolean) => void = () => undefined;
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockReturnValue(
      new Promise<boolean>((resolve) => {
        resolveSetting = resolve;
      })
    );
    const remove = jest.fn();
    jest.spyOn(AccessibilityInfo, 'addEventListener').mockReturnValue(buildSubscription(remove));

    const { result, unmount } = await renderHook(() => useReducedMotion());
    await unmount();
    await act(async () => {
      resolveSetting(true);
    });

    expect(remove).toHaveBeenCalledTimes(1);
    expect(result.current).toBeUndefined();
  });
});
