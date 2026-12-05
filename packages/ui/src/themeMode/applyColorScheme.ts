import { Appearance } from 'react-native';

import type { ThemeMode } from './types';

// Native: forces the chosen scheme through Appearance (NativeWind follows it); null hands control back to the system.
export function applyColorScheme(mode: ThemeMode | null): void {
  Appearance.setColorScheme(mode ?? 'unspecified');
}
