import type { ThemeMode } from './types';

// Accessible names for the toggle; they describe the action, while the icon shows the current mode.
export const THEME_TOGGLE_LABELS: Record<ThemeMode, string> = {
  light: 'Switch to dark theme',
  dark: 'Switch to light theme',
};

// Icon shown for each mode: the sun for light and the crescent moon for dark, as in the Figma toggle.
export const THEME_TOGGLE_ICONS = {
  light: 'sun',
  dark: 'moon',
} as const;

// Touch slop that grows the 40px button to the 48 by 44 target.
export const THEME_TOGGLE_HIT_SLOP = { top: 2, bottom: 2, left: 4, right: 4 } as const;
