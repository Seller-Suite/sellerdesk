import type { ThemeModeStorage } from '@repo/ui';
import * as SecureStore from 'expo-secure-store';

import { THEME_MODE_STORAGE_KEY } from './constants';
import { parseThemeMode } from './utils';

// Native storage: the chosen mode is kept in the device keychain/keystore next to the other app settings.
export const themeModeStorage: ThemeModeStorage = {
  read: async () => parseThemeMode(await SecureStore.getItemAsync(THEME_MODE_STORAGE_KEY)),
  write: (mode) => SecureStore.setItemAsync(THEME_MODE_STORAGE_KEY, mode),
};
