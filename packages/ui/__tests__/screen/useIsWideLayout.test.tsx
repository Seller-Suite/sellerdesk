import { renderHook } from '@testing-library/react-native';
import { Dimensions } from 'react-native';

import { breakpoints } from '@repo/theme';

import { useIsWideLayout } from '../../src/screen/useIsWideLayout';

// Sets the window width the hook reads through useWindowDimensions.
function setWindowWidth(width: number) {
  Dimensions.set({
    window: { width, height: 900, scale: 1, fontScale: 1 },
    screen: { width, height: 900, scale: 1, fontScale: 1 },
  });
}

describe('useIsWideLayout', () => {
  afterEach(() => {
    setWindowWidth(390);
  });

  it('is false for a narrow window', async () => {
    setWindowWidth(390);

    const { result } = await renderHook(() => useIsWideLayout());

    expect(result.current).toBe(false);
  });

  it('is true at the lg breakpoint', async () => {
    setWindowWidth(breakpoints.lg);

    const { result } = await renderHook(() => useIsWideLayout());

    expect(result.current).toBe(true);
  });

  it('is false just below the lg breakpoint', async () => {
    setWindowWidth(breakpoints.lg - 1);

    const { result } = await renderHook(() => useIsWideLayout());

    expect(result.current).toBe(false);
  });
});
