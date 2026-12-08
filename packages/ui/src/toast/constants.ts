import type { IconName } from '../icon';
import type { ThemeColorToken } from '../themeColor';

import type { ToastTone } from './types';

// Default time a toast stays on screen before it auto-dismisses, in milliseconds.
export const TOAST_DEFAULT_DURATION_MS = 5000;

// Subtle tinted fill per tone; the message text keeps the default foreground for contrast.
export const TOAST_TONE_CLASSES: Record<ToastTone, string> = {
  success: 'bg-success-subtle',
  info: 'bg-info-subtle',
  warning: 'bg-warning-subtle',
  destructive: 'bg-destructive-subtle',
};

// Leading icon per tone.
export const TOAST_ICON_BY_TONE: Record<ToastTone, IconName> = {
  success: 'checkCircle',
  info: 'info',
  warning: 'alertTriangle',
  destructive: 'alertCircle',
};

// Leading icon colour per tone, matching the tone's text colour in the theme.
export const TOAST_ICON_COLOR_BY_TONE: Record<ToastTone, ThemeColorToken> = {
  success: 'success',
  info: 'info',
  warning: 'warning',
  destructive: 'destructive',
};

// Live region role and priority per tone: failures interrupt as alerts. React Native has no status role,
// so the other tones use a text role with a polite live region, which is the closest equivalent.
export const TOAST_ANNOUNCEMENT_BY_TONE: Record<
  ToastTone,
  { liveRegion: 'assertive' | 'polite'; role: 'alert' | 'text' }
> = {
  success: { liveRegion: 'polite', role: 'text' },
  info: { liveRegion: 'polite', role: 'text' },
  warning: { liveRegion: 'polite', role: 'text' },
  destructive: { liveRegion: 'assertive', role: 'alert' },
};

// Accessible name of the dismiss control, which is the only control on a toast.
export const TOAST_DISMISS_LABEL = 'Dismiss notification';

// Longest an iOS announcement is held before the next queued one is spoken, when VoiceOver sends no finished report (for example with VoiceOver off).
export const TOAST_IOS_ANNOUNCEMENT_FALLBACK_MS = 5000;

// Prefix of generated toast ids, so ids are readable in tests and logs.
export const TOAST_ID_PREFIX = 'toast-';
