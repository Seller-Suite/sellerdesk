import type { ThemeColorToken } from '../themeColor';

import type { BannerTone } from './types';

// Flat tinted background per tone, with no border; the error fill is the raised surface, as in the Figma sign-in error message.
export const BANNER_TONE_CLASSES: Record<BannerTone, string> = {
  error: 'bg-muted',
  info: 'bg-info-subtle',
  success: 'bg-success-subtle',
};

// Message text colour per tone, so the body text carries the tone rather than the default foreground.
export const BANNER_TEXT_TONE_CLASSES: Record<BannerTone, string> = {
  error: 'text-destructive',
  info: 'text-info',
  success: 'text-success',
};

// Leading icon colour per tone, matching the text colour.
export const BANNER_ICON_TOKEN: Record<BannerTone, ThemeColorToken> = {
  error: 'destructive',
  info: 'info',
  success: 'success',
};
