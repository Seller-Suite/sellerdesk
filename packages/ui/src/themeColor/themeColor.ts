import { useColorScheme } from 'react-native';

import { darkColors, lightColors, type ThemeColors } from '@repo/theme';

export type ThemeColorToken = keyof ThemeColors;

// Returns the hex value of a theme colour token for the current system colour scheme.
export function useThemeColor(token: ThemeColorToken): string {
  const colorScheme = useColorScheme();

  return colorScheme === 'dark' ? darkColors[token] : lightColors[token];
}
