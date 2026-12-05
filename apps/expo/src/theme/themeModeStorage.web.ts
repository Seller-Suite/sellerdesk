import type { ThemeModeStorage } from '@repo/ui';

import { THEME_MODE_STORAGE_KEY } from './constants';
import { parseThemeMode } from './utils';

// Web storage: the chosen mode lives in localStorage; blocked or missing storage means "follow the system".
export const themeModeStorage: ThemeModeStorage = {
  read: () => {
    try {
      return parseThemeMode(window.localStorage.getItem(THEME_MODE_STORAGE_KEY));
    } catch {
      return null;
    }
  },
  write: (mode) => {
    try {
      window.localStorage.setItem(THEME_MODE_STORAGE_KEY, mode);
    } catch {
      // The choice still applies for this session when storage is blocked.
    }
  },
};
