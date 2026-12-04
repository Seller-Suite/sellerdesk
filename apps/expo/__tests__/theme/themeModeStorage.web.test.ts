import { THEME_MODE_STORAGE_KEY } from '../../src/theme/constants';
import { themeModeStorage } from '../../src/theme/themeModeStorage.web';

// Installs a fake window with the given localStorage for the test.
function stubLocalStorage(localStorage: Partial<Storage>): void {
  Object.defineProperty(globalThis, 'window', { value: { localStorage }, configurable: true });
}

describe('themeModeStorage (web)', () => {
  afterEach(() => {
    Reflect.deleteProperty(globalThis, 'window');
  });

  it('reads and validates the saved mode', () => {
    stubLocalStorage({ getItem: (key) => (key === THEME_MODE_STORAGE_KEY ? 'dark' : null) });

    expect(themeModeStorage.read()).toBe('dark');
  });

  it('treats an unknown saved value as following the system', () => {
    stubLocalStorage({ getItem: () => 'blue' });

    expect(themeModeStorage.read()).toBeNull();
  });

  it('follows the system when localStorage throws on read', () => {
    stubLocalStorage({
      getItem: () => {
        throw new Error('blocked');
      },
    });

    expect(themeModeStorage.read()).toBeNull();
  });

  it('saves the chosen mode', () => {
    const setItem = jest.fn();
    stubLocalStorage({ setItem });

    themeModeStorage.write('light');

    expect(setItem).toHaveBeenCalledWith(THEME_MODE_STORAGE_KEY, 'light');
  });

  it('does not throw when localStorage throws on write', () => {
    stubLocalStorage({
      setItem: () => {
        throw new Error('quota');
      },
    });

    expect(() => themeModeStorage.write('dark')).not.toThrow();
  });
});
