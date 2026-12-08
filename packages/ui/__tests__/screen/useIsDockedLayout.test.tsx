import { cleanup, renderHook } from '@testing-library/react-native';
import { Dimensions } from 'react-native';

import { breakpoints } from '@repo/theme';

import { useIsDockedLayout } from '../../src/screen/useIsDockedLayout';

// Sets the window width the hook reads through useWindowDimensions.
function setWindowWidth(width: number) {
  Dimensions.set({
    window: { width, height: 900, scale: 1, fontScale: 1 },
    screen: { width, height: 900, scale: 1, fontScale: 1 },
  });
}

describe('useIsDockedLayout', () => {
  afterEach(async () => {
    // Unmount first, so the width reset does not update a mounted hook outside act().
    await cleanup();
    setWindowWidth(390);
  });

  it('is false for a width in the lg range, where the customer panel is an overlay', async () => {
    setWindowWidth(breakpoints.lg);

    const { result } = await renderHook(() => useIsDockedLayout());

    expect(result.current).toBe(false);
  });

  it('is true at the xl breakpoint', async () => {
    setWindowWidth(breakpoints.xl);

    const { result } = await renderHook(() => useIsDockedLayout());

    expect(result.current).toBe(true);
  });

  it('is false just below the xl breakpoint', async () => {
    setWindowWidth(breakpoints.xl - 1);

    const { result } = await renderHook(() => useIsDockedLayout());

    expect(result.current).toBe(false);
  });
});
