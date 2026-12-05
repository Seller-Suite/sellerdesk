import { useContext } from 'react';
import { useColorScheme } from 'react-native';

import { ThemeModeContext } from './themeModeContext';
import type { ThemeMode } from './types';

// Returns the scheme a surface is painted in: the in-app mode inside a ThemeModeProvider, otherwise the system scheme.
export function useResolvedThemeMode(): ThemeMode {
  const systemScheme = useColorScheme();
  const themeMode = useContext(ThemeModeContext);

  if (themeMode) return themeMode.mode;
  return systemScheme === 'dark' ? 'dark' : 'light';
}
