import { darkColors, lightColors } from '@repo/theme';

import { getAuthNavigationTheme, getNavigationTheme } from '../../src/theme/navigationTheme';

describe('getNavigationTheme', () => {
  it('maps light tokens onto the navigation colours', () => {
    const { colors, dark } = getNavigationTheme('light');

    expect(dark).toBe(false);
    expect(colors).toMatchObject({
      primary: lightColors.primary,
      background: lightColors.background,
      card: lightColors.card,
      text: lightColors.foreground,
      border: lightColors.border,
      notification: lightColors.destructive,
    });
  });

  it('maps dark tokens onto the navigation colours', () => {
    const { colors, dark } = getNavigationTheme('dark');

    expect(dark).toBe(true);
    expect(colors).toMatchObject({
      primary: darkColors.primary,
      background: darkColors.background,
      card: darkColors.card,
      text: darkColors.foreground,
      border: darkColors.border,
      notification: darkColors.destructive,
    });
  });
});

describe('getAuthNavigationTheme', () => {
  it.each(['light', 'dark'] as const)('keeps the %s colours but clears the background', (mode) => {
    const authTheme = getAuthNavigationTheme(mode);

    expect(authTheme.colors.background).toBe('transparent');
    expect(authTheme.colors.card).toBe(getNavigationTheme(mode).colors.card);
  });
});
