import type { PasswordToggleMode } from './types';

// Touch slop that widens the 24px toggle column to a 44px touch target.
export const PASSWORD_TOGGLE_HIT_SLOP = { top: 0, bottom: 0, left: 10, right: 10 } as const;

// Right padding that keeps typed characters clear of the toggle, per in-field toggle mode (none reserves nothing).
export const PASSWORD_TOGGLE_RESERVED_WIDTH: Record<Exclude<PasswordToggleMode, 'none'>, number> = {
  icon: 48,
  text: 72,
};

// Accessible names for the toggle in each state.
export const PASSWORD_SHOW_LABEL = 'Show password';
export const PASSWORD_HIDE_LABEL = 'Hide password';
