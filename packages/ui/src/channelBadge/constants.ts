import type { IconName, IconSize } from '../icon';

import type { ChannelBadgeSize, ChannelBadgeType } from './types';

// Channel fill per type, using the channel tokens so the white glyph stays legible in both themes.
export const CHANNEL_BADGE_FILL_CLASSES: Record<ChannelBadgeType, string> = {
  instagram: 'bg-channel-instagram',
  whatsapp: 'bg-channel-whatsapp',
};

// Channel names spoken by default; the channel name is the accessible label.
export const CHANNEL_BADGE_LABELS: Record<ChannelBadgeType, string> = {
  instagram: 'Instagram',
  whatsapp: 'WhatsApp',
};

// Circle size classes per badge size, on the spacing scale.
export const CHANNEL_BADGE_SIZE_CLASSES: Record<ChannelBadgeSize, string> = {
  sm: 'size-6',
  md: 'size-8',
};

// Glyph size per badge size, using the Icon sizes so the glyph sits inside the circle.
export const CHANNEL_BADGE_ICON_SIZE: Record<ChannelBadgeSize, IconSize> = {
  sm: 16,
  md: 20,
};

// Lucide ships no brand marks, so a chat bubble stands in until the Instagram and WhatsApp glyphs are supplied.
export const CHANNEL_BADGE_GLYPH: IconName = 'messageCircle';
