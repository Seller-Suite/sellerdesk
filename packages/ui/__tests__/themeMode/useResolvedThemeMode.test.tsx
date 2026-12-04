import { renderHook } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import type { ColorSchemeName } from 'react-native';

import { ThemeModeContext } from '../../src/themeMode/themeModeContext';
import { useResolvedThemeMode } from '../../src/themeMode/useResolvedThemeMode';
import type { ThemeModeContextValue } from '../../src/themeMode/types';

const mockUseColorScheme = jest.fn<ColorSchemeName | null, []>();

// Replaces the native colour scheme hook so each test can choose the system scheme.
jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({
  __esModule: true,
  default: () => mockUseColorScheme(),
}));

// Wraps the hook in a ThemeModeContext value so a test can force the in-app mode.
function withMode(mode: ThemeModeContextValue['mode']) {
  const value: ThemeModeContextValue = { mode, setMode: jest.fn(), toggleMode: jest.fn() };

  return function ModeWrapper({ children }: { children: ReactNode }) {
    return <ThemeModeContext.Provider value={value}>{children}</ThemeModeContext.Provider>;
  };
}

describe('useResolvedThemeMode', () => {
  it('follows the system scheme outside a ThemeModeProvider', async () => {
    mockUseColorScheme.mockReturnValue('dark');

    const { result } = await renderHook(() => useResolvedThemeMode());

    expect(result.current).toBe('dark');
  });

  it('falls back to light when the system scheme is unknown', async () => {
    mockUseColorScheme.mockReturnValue(null);

    const { result } = await renderHook(() => useResolvedThemeMode());

    expect(result.current).toBe('light');
  });

  it('prefers the in-app mode over the system scheme', async () => {
    mockUseColorScheme.mockReturnValue('light');

    const { result } = await renderHook(() => useResolvedThemeMode(), {
      wrapper: withMode('dark'),
    });

    expect(result.current).toBe('dark');
  });
});
