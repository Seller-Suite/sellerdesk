import { darkColors, lightColors } from '@repo/theme';
import type { ThemeMode } from '@repo/ui';
import { DarkTheme, DefaultTheme, type Theme } from 'expo-router';

// Builds the navigation theme for a mode from SellerDesk tokens, so stack screens never paint react-navigation's light default.
export function getNavigationTheme(mode: ThemeMode): Theme {
  const baseTheme = mode === 'dark' ? DarkTheme : DefaultTheme;
  const palette = mode === 'dark' ? darkColors : lightColors;

  return {
    ...baseTheme,
    colors: {
      ...baseTheme.colors,
      primary: palette.primary,
      background: palette.background,
      card: palette.card,
      text: palette.foreground,
      border: palette.border,
      notification: palette.destructive,
    },
  };
}

// Same theme with a transparent background, so the auth canvas behind the auth stack shows through in both modes.
export function getAuthNavigationTheme(mode: ThemeMode): Theme {
  const navigationTheme = getNavigationTheme(mode);

  return { ...navigationTheme, colors: { ...navigationTheme.colors, background: 'transparent' } };
}
