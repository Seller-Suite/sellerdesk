import { createContext } from 'react';

import type { ThemeModeContextValue } from './types';

// Holds the theme mode; null outside a provider so shared hooks can fall back to the system scheme.
export const ThemeModeContext = createContext<ThemeModeContextValue | null>(null);
