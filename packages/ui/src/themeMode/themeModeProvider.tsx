import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Platform, useColorScheme } from 'react-native';

import { applyColorScheme } from './applyColorScheme';
import { ThemeModeContext } from './themeModeContext';
import type { ThemeMode, ThemeModeContextValue, ThemeModeStorage } from './types';
import { getOppositeMode, resolveThemeMode } from './utils';

export type ThemeModeProviderProps = {
  children: ReactNode;
  storage: ThemeModeStorage;
};

// Owns the light/dark choice: loads it after mount, applies it to the platform and saves changes.
// Nothing is applied until the saved choice is read, so a pre-paint web theme is not reset to the system theme.
export function ThemeModeProvider({ children, storage }: ThemeModeProviderProps) {
  const systemScheme = useColorScheme();
  const [preference, setPreference] = useState<ThemeMode | null>(null);
  const [isLoaded, setIsLoaded] = useState(false);
  const hasChosenModeRef = useRef(false);

  useEffect(() => {
    let isCancelled = false;

    // Reads the saved mode; an unreadable store falls back to following the system.
    const loadSavedMode = async () => {
      try {
        const savedMode = await storage.read();
        if (!isCancelled && !hasChosenModeRef.current) setPreference(savedMode);
      } catch {
        if (!isCancelled && !hasChosenModeRef.current) setPreference(null);
      } finally {
        if (!isCancelled) setIsLoaded(true);
      }
    };
    void loadSavedMode();

    return () => {
      isCancelled = true;
    };
  }, [storage]);

  useEffect(() => {
    if (isLoaded) applyColorScheme(preference);
  }, [isLoaded, preference]);

  // Web is statically rendered with a light system scheme, so it shows light until the saved choice is read; this keeps hydration identical.
  const visibleSystemScheme = Platform.OS === 'web' && !isLoaded ? 'light' : systemScheme;
  const mode = resolveThemeMode(preference, visibleSystemScheme);

  // Selects a mode, shows it at once and saves it; a failed or throwing save keeps the in-memory choice.
  // A choice made before the saved mode is read wins over that late read.
  const setMode = useCallback(
    (nextMode: ThemeMode) => {
      hasChosenModeRef.current = true;
      setPreference(nextMode);
      setIsLoaded(true);
      try {
        void Promise.resolve(storage.write(nextMode)).catch(() => undefined);
      } catch {
        // A synchronous storage failure is ignored the same way as a rejected save.
      }
    },
    [storage]
  );

  // Switches to the opposite of the mode currently on screen.
  const toggleMode = useCallback(() => setMode(getOppositeMode(mode)), [mode, setMode]);

  const value = useMemo<ThemeModeContextValue>(
    () => ({ mode, setMode, toggleMode }),
    [mode, setMode, toggleMode]
  );

  return <ThemeModeContext.Provider value={value}>{children}</ThemeModeContext.Provider>;
}
