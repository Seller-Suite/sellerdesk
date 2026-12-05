import { getOppositeMode, resolveThemeMode } from '../../src/themeMode/utils';

describe('resolveThemeMode', () => {
  it('prefers the saved choice over the system scheme', () => {
    expect(resolveThemeMode('light', 'dark')).toBe('light');
    expect(resolveThemeMode('dark', 'light')).toBe('dark');
  });

  it('follows the system scheme without a saved choice', () => {
    expect(resolveThemeMode(null, 'dark')).toBe('dark');
    expect(resolveThemeMode(null, 'light')).toBe('light');
  });

  it('treats an unknown system scheme as light', () => {
    expect(resolveThemeMode(null, null)).toBe('light');
    expect(resolveThemeMode(null, undefined)).toBe('light');
  });
});

describe('getOppositeMode', () => {
  it('flips between light and dark', () => {
    expect(getOppositeMode('light')).toBe('dark');
    expect(getOppositeMode('dark')).toBe('light');
  });
});
