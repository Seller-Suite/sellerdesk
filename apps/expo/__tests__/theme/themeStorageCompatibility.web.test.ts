import { themeModeStorage } from '../../src/theme/themeModeStorage.web';

// The key written by every build before the SellerSet rename. Older builds still in use read and write only this key.
const LEGACY_KEY = 'sellerdesk.themeMode';
// A key a future release might add. It must never override the legacy key while older builds are in the field.
const FUTURE_KEY = 'sellerset.themeMode';

// Installs a fake window whose localStorage is backed by a map, and returns that map.
function installLocalStorage(initial: Record<string, string>) {
  const values = new Map(Object.entries(initial));
  Object.defineProperty(globalThis, 'window', {
    value: {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
      },
    },
    configurable: true,
  });
  return values;
}

describe('theme storage mixed-version compatibility (web)', () => {
  afterEach(() => Reflect.deleteProperty(globalThis, 'window'));

  it('reads a choice saved by an older build', () => {
    installLocalStorage({ [LEGACY_KEY]: 'dark' });

    expect(themeModeStorage.read()).toBe('dark');
  });

  it('lets the legacy key win when a newer key disagrees', () => {
    installLocalStorage({ [LEGACY_KEY]: 'dark', [FUTURE_KEY]: 'light' });

    expect(themeModeStorage.read()).toBe('dark');
  });

  it('ignores a newer key when the legacy key is empty', () => {
    installLocalStorage({ [FUTURE_KEY]: 'light' });

    expect(themeModeStorage.read()).toBeNull();
  });

  it('writes only the legacy key so older builds read the new choice', () => {
    const values = installLocalStorage({});

    themeModeStorage.write('light');

    expect([...values.keys()]).toEqual([LEGACY_KEY]);
    expect(themeModeStorage.read()).toBe('light');
  });
});
