import { darkColors, lightColors, type ThemeColors } from '@repo/theme';

import { useResolvedThemeMode } from '../themeMode/useResolvedThemeMode';

export type ThemeColorToken = keyof ThemeColors;

// Returns the hex value of a theme colour token for the chosen mode, or the system scheme outside a ThemeModeProvider.
export function useThemeColor(token: ThemeColorToken): string {
  const mode = useResolvedThemeMode();

  return mode === 'dark' ? darkColors[token] : lightColors[token];
}
