import * as SecureStore from 'expo-secure-store';

import { THEME_MODE_STORAGE_KEY, THEME_PREPAINT_SCRIPT } from '../../src/theme/constants';
import { themeModeStorage } from '../../src/theme/themeModeStorage';

jest.mock('expo-secure-store', () => ({
  getItem: jest.fn(),
  getItemAsync: jest.fn(),
  setItemAsync: jest.fn(),
}));
jest.mock('react-native/Libraries/Utilities/Appearance', () => ({
  setColorScheme: mockApplyAppearance,
}));

const mockApplyAppearance = jest.fn();

// The key written by every build before the SellerSet rename. Older builds still in use read and write only this key.
const LEGACY_KEY = 'sellerdesk.themeMode';
// A key a future release might add. It must never override the legacy key while older builds are in the field.
const FUTURE_KEY = 'sellerset.themeMode';

// Backs the mocked secure store with one key-value map so native read, write and bootstrap see the same data.
function installSecureStore(initial: Record<string, string>) {
  const values = new Map(Object.entries(initial));
  jest.mocked(SecureStore.getItemAsync).mockImplementation(async (key) => values.get(key) ?? null);
  jest.mocked(SecureStore.getItem).mockImplementation((key) => values.get(key) ?? null);
  jest.mocked(SecureStore.setItemAsync).mockImplementation(async (key, value) => {
    values.set(key, value);
  });
  return values;
}

describe('theme storage mixed-version compatibility (native)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('keeps the legacy key literal so older builds and new builds share one saved choice', () => {
    expect(THEME_MODE_STORAGE_KEY).toBe(LEGACY_KEY);
    expect(THEME_PREPAINT_SCRIPT).toContain(`getItem('${LEGACY_KEY}')`);
    expect(THEME_PREPAINT_SCRIPT).not.toContain(FUTURE_KEY);
  });

  it('reads a choice saved by an older build', async () => {
    installSecureStore({ [LEGACY_KEY]: 'dark' });

    await expect(themeModeStorage.read()).resolves.toBe('dark');
  });

  it('lets the legacy key win when a newer key disagrees, so a rolled-back build never sees a split choice', async () => {
    installSecureStore({ [LEGACY_KEY]: 'dark', [FUTURE_KEY]: 'light' });

    await expect(themeModeStorage.read()).resolves.toBe('dark');
  });

  it('ignores a newer key when the legacy key is empty, because the legacy key stays authoritative', async () => {
    installSecureStore({ [FUTURE_KEY]: 'light' });

    await expect(themeModeStorage.read()).resolves.toBeNull();
  });

  it('writes only the legacy key so older builds read the new choice', async () => {
    const values = installSecureStore({});

    await themeModeStorage.write('dark');

    expect([...values.keys()]).toEqual([LEGACY_KEY]);
    await expect(themeModeStorage.read()).resolves.toBe('dark');
  });

  it('applies the legacy choice at iOS startup and before first paint on web', () => {
    installSecureStore({ [LEGACY_KEY]: 'dark', [FUTURE_KEY]: 'light' });
    jest.isolateModules(() => {
      jest.requireActual('../../src/theme/bootstrapThemeMode.ios');
    });
    expect(mockApplyAppearance).toHaveBeenCalledWith('dark');

    const dataset: Record<string, string> = {};
    const storedValues: Record<string, string> = { [LEGACY_KEY]: 'dark', [FUTURE_KEY]: 'light' };
    const fakeWindow = { localStorage: { getItem: (key: string) => storedValues[key] ?? null } };
    new Function('window', 'document', THEME_PREPAINT_SCRIPT)(fakeWindow, {
      documentElement: { dataset },
    });
    expect(dataset.theme).toBe('dark');
  });
});
