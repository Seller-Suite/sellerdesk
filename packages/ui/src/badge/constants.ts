import type { BadgeTone } from './types';

// Largest count shown as a number; anything above it displays as max+ (99+ by default).
export const BADGE_DEFAULT_MAX = 99;

// Fill per tone; the primary fill is the brand colour that carries unread counts.
export const BADGE_TONE_CLASSES: Record<BadgeTone, string> = {
  primary: 'bg-primary',
  neutral: 'bg-muted',
};

// Count text colour per tone, so the number stays readable on its fill.
export const BADGE_TEXT_CLASSES: Record<BadgeTone, string> = {
  primary: 'text-primary-foreground',
  neutral: 'text-foreground',
};
