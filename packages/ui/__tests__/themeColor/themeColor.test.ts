import { renderHook } from '@testing-library/react-native';
import type { ColorSchemeName } from 'react-native';

import { darkColors, lightColors } from '@repo/theme';

import { useThemeColor } from '../../src/themeColor';

const mockUseColorScheme = jest.fn<ColorSchemeName | null, []>();

// Replaces the native colour scheme hook so each test can choose the system scheme.
jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({
  __esModule: true,
  default: () => mockUseColorScheme(),
}));

describe('useThemeColor', () => {
  it('returns the light palette value when the system scheme is light', async () => {
    mockUseColorScheme.mockReturnValue('light');

    const { result } = await renderHook(() => useThemeColor('primary'));

    expect(result.current).toBe(lightColors.primary);
  });

  it('returns the dark palette value when the system scheme is dark', async () => {
    mockUseColorScheme.mockReturnValue('dark');

    const { result } = await renderHook(() => useThemeColor('foreground'));

    expect(result.current).toBe(darkColors.foreground);
  });

  it('falls back to the light palette when the scheme is unknown', async () => {
    mockUseColorScheme.mockReturnValue(null);

    const { result } = await renderHook(() => useThemeColor('mutedForeground'));

    expect(result.current).toBe(lightColors.mutedForeground);
  });
});
