import type { PasswordToggleMode } from './types';

// Trailing toggle overlay: pinned to the right edge of the input and centred vertically.
export const PASSWORD_TOGGLE_CLASSES =
  'absolute inset-y-0 right-0 items-center justify-center px-3';

// Right padding that keeps typed characters clear of the toggle, per toggle mode.
export const PASSWORD_TOGGLE_RESERVED_WIDTH: Record<PasswordToggleMode, number> = {
  icon: 48,
  text: 72,
};

// Accessible names for the toggle in each state.
export const PASSWORD_SHOW_LABEL = 'Show password';
export const PASSWORD_HIDE_LABEL = 'Hide password';
