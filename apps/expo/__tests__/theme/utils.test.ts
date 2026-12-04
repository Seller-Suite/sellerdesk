import { THEME_MODE_STORAGE_KEY, THEME_PREPAINT_SCRIPT } from '../../src/theme/constants';
import { parseThemeMode } from '../../src/theme/utils';

describe('parseThemeMode', () => {
  it.each(['light', 'dark'] as const)('accepts %s', (mode) => {
    expect(parseThemeMode(mode)).toBe(mode);
  });

  it.each([null, undefined, '', 'system', 'DARK'])('treats %p as following the system', (value) => {
    expect(parseThemeMode(value)).toBeNull();
  });
});

describe('THEME_PREPAINT_SCRIPT', () => {
  // Runs the script against a fake window and document and returns the data-theme it set.
  function runScript(storedValue: string | null, shouldThrow = false): string | undefined {
    const dataset: Record<string, string> = {};
    const fakeWindow = {
      localStorage: {
        getItem: (key: string) => {
          if (shouldThrow) throw new Error('blocked');
          return key === THEME_MODE_STORAGE_KEY ? storedValue : null;
        },
      },
    };
    const fakeDocument = { documentElement: { dataset } };
    new Function('window', 'document', THEME_PREPAINT_SCRIPT)(fakeWindow, fakeDocument);

    return dataset.theme;
  }

  it('applies a saved light or dark choice', () => {
    expect(runScript('dark')).toBe('dark');
    expect(runScript('light')).toBe('light');
  });

  it('leaves the theme to the system when nothing valid is saved', () => {
    expect(runScript(null)).toBeUndefined();
    expect(runScript('purple')).toBeUndefined();
  });

  it('does not throw when storage is blocked', () => {
    expect(runScript('dark', true)).toBeUndefined();
  });
});
