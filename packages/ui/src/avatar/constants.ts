import type { TypographyVariant } from '@repo/theme';

import type { AvatarSize } from './types';

// Square size classes per avatar size, all on the 4px spacing scale.
export const AVATAR_SIZE_CLASSES: Record<AvatarSize, string> = {
  sm: 'size-8',
  md: 'size-10',
  lg: 'size-14',
};

// Initials typography per size, so the letters fit inside the circle.
export const AVATAR_INITIALS_VARIANT: Record<AvatarSize, TypographyVariant> = {
  sm: 'caption',
  md: 'label',
  lg: 'title',
};

// Fallback fill: the lavender selected surface, which keeps the primary initials above 4.5:1.
export const AVATAR_FALLBACK_CLASSES = 'bg-accent';

// Initials colour; the text colour class stops the Text primitive from adding its default colour.
export const AVATAR_INITIALS_CLASSES = 'text-primary';
