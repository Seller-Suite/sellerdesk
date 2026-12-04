import { useContext } from 'react';

import { ThemeModeContext } from './themeModeContext';
import type { ThemeModeContextValue } from './types';

// Returns the current theme mode and its setters; it must be used under a ThemeModeProvider.
export function useThemeMode(): ThemeModeContextValue {
  const context = useContext(ThemeModeContext);
  if (!context) throw new Error('useThemeMode must be used inside a ThemeModeProvider.');

  return context;
}
