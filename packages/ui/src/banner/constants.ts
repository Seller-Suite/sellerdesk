import type { ThemeColorToken } from '../themeColor';

import type { BannerTone } from './types';

// Layout shared by every banner: leading icon and text row, 8px radius and 16px padding from the Figma error banner.
export const BANNER_BASE_CLASSES = 'flex-row items-start gap-3 rounded-sm border p-4';

// Tinted background and border per tone; error uses the danger tint.
export const BANNER_TONE_CLASSES: Record<BannerTone, string> = {
  error: 'bg-danger-subtle border-danger',
  info: 'bg-surface-selected border-primary',
  success: 'bg-success-subtle border-success',
};

// Leading icon colour per tone.
export const BANNER_ICON_TOKEN: Record<BannerTone, ThemeColorToken> = {
  error: 'danger',
  info: 'primary',
  success: 'success',
};
