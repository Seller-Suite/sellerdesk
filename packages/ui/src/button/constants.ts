import type { ThemeColorToken } from '../themeColor';

import type { ButtonSize, ButtonVariant } from './types';

// Background and border classes per variant. Primary uses the primary-edge border, which is the control border in light and matches the fill in dark, as in Figma.
export const BUTTON_VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary: 'bg-primary border-primary-edge',
  secondary: 'bg-surface border-control-border',
  ghost: 'bg-transparent border-transparent',
};

// Disabled fill and border per variant: primary drops to the raised surface instead of a dimmed brand fill.
export const BUTTON_DISABLED_VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary: 'bg-surface-muted border-control-border',
  secondary: 'bg-surface border-control-border',
  ghost: 'bg-transparent border-transparent',
};

// Heights per size, all at or above the 44px touch target: sm 44px (raised from the 40px Figma alternative), md 48px, lg 56px.
export const BUTTON_SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'h-11',
  md: 'h-12',
  lg: 'h-14',
};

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

// Spinner colour while disabled, matching BUTTON_DISABLED_LABEL_CLASSES so it stays visible on the muted fill.
export const BUTTON_DISABLED_SPINNER_TOKEN: ThemeColorToken = 'mutedText';
