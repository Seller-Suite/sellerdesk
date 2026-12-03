import type { ThemeColorToken } from '../themeColor';

import type { ButtonSize, ButtonVariant } from './types';

// Shared layout, radius and border classes for every button; heights come from BUTTON_SIZE_CLASSES.
export const BUTTON_BASE_CLASSES =
  'flex-row items-center justify-center gap-2 rounded-sm border px-4';

// Background and border classes per variant. Figma buttons use the primary, surface and transparent fills.
export const BUTTON_VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary: 'bg-primary border-primary',
  secondary: 'bg-surface border-border',
  ghost: 'bg-transparent border-transparent',
};

// Heights per size, all at or above the 44px touch target: sm 44px (raised from the 40px Figma alternative), md 48px, lg 56px.
export const BUTTON_SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'h-11',
  md: 'h-12',
  lg: 'h-14',
};

// Label size: 14px on web and 16px on native, matching the Figma buttons on each platform (native: is a platform media variant).
export const BUTTON_LABEL_SIZE_CLASSES = 'native:text-label-large';

// Label text colour per variant, applied to the Text inside the button.
export const BUTTON_LABEL_CLASSES: Record<ButtonVariant, string> = {
  primary: 'text-on-primary',
  secondary: 'text-foreground',
  ghost: 'text-primary',
};

// Theme colour token for the loading spinner, matching each variant's label colour.
export const BUTTON_SPINNER_TOKEN: Record<ButtonVariant, ThemeColorToken> = {
  primary: 'onPrimary',
  secondary: 'text',
  ghost: 'primary',
};
