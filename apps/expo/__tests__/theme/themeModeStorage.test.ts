import * as SecureStore from 'expo-secure-store';

import { THEME_MODE_STORAGE_KEY } from '../../src/theme/constants';
import { themeModeStorage } from '../../src/theme/themeModeStorage';

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(),
  setItemAsync: jest.fn(),
}));

const mockedStore = jest.mocked(SecureStore);

describe('themeModeStorage (native)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('reads a saved mode from the secure store', async () => {
    mockedStore.getItemAsync.mockResolvedValue('dark');

    await expect(themeModeStorage.read()).resolves.toBe('dark');
    expect(mockedStore.getItemAsync).toHaveBeenCalledWith(THEME_MODE_STORAGE_KEY);
  });

  it('ignores an unknown stored value', async () => {
    mockedStore.getItemAsync.mockResolvedValue('sepia');

    await expect(themeModeStorage.read()).resolves.toBeNull();
  });

  it('writes the chosen mode to the secure store', async () => {
    await themeModeStorage.write('light');

    expect(mockedStore.setItemAsync).toHaveBeenCalledWith(THEME_MODE_STORAGE_KEY, 'light');
  });
});
