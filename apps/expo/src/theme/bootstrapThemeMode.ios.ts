import * as SecureStore from 'expo-secure-store';
import { Appearance } from 'react-native';

import { THEME_MODE_STORAGE_KEY } from './constants';
import { parseThemeMode } from './utils';

/** Applies the persisted iOS appearance before NativeWind subscribes during the first render. */
function applySavedThemeMode() {
  try {
    const mode = parseThemeMode(SecureStore.getItem(THEME_MODE_STORAGE_KEY));
    if (mode) Appearance.setColorScheme(mode);
  } catch {
    // An unavailable keychain leaves the system appearance in place.
  }
}

applySavedThemeMode();
