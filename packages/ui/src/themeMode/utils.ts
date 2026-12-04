import type { ColorSchemeName } from 'react-native';

import type { ThemeMode } from './types';

// Picks the mode to show: the saved choice, otherwise the system scheme (unknown counts as light).
export function resolveThemeMode(
  preference: ThemeMode | null,
  systemScheme: ColorSchemeName | null | undefined
): ThemeMode {
  if (preference) return preference;

  return systemScheme === 'dark' ? 'dark' : 'light';
}

// Returns the opposite mode, used by the toggle button.
export function getOppositeMode(mode: ThemeMode): ThemeMode {
  return mode === 'dark' ? 'light' : 'dark';
}
