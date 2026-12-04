// The two colour modes the app can show.
export type ThemeMode = 'light' | 'dark';

// Persists the chosen mode; read may be sync or async, and a null result means "follow the system".
export type ThemeModeStorage = {
  read: () => ThemeMode | null | Promise<ThemeMode | null>;
  write: (mode: ThemeMode) => void | Promise<void>;
};

// What useThemeMode returns: the mode on screen plus actions to change it.
export type ThemeModeContextValue = {
  mode: ThemeMode;
  setMode: (mode: ThemeMode) => void;
  toggleMode: () => void;
};
