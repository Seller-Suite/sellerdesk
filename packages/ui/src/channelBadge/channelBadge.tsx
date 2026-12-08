import { Box, type BoxProps } from '../box';
import { Icon } from '../icon';
import { joinClassNames } from '../utils';

import {
  CHANNEL_BADGE_FILL_CLASSES,
  CHANNEL_BADGE_GLYPH,
  CHANNEL_BADGE_ICON_SIZE,
  CHANNEL_BADGE_LABELS,
  CHANNEL_BADGE_SIZE_CLASSES,
} from './constants';
import type { ChannelBadgeSize, ChannelBadgeType } from './types';

export type { ChannelBadgeSize, ChannelBadgeType } from './types';

export type ChannelBadgeProps = Omit<BoxProps, 'children'> & {
  size?: ChannelBadgeSize;
  type: ChannelBadgeType;
};

// Renders a coloured circle with a chat glyph for the channel; it is announced by the channel name unless accessibilityLabel overrides it.
export function ChannelBadge({
  accessibilityLabel,
  className,
  size = 'sm',
  type,
  ...props
}: ChannelBadgeProps) {
  return (
    <Box
      accessibilityLabel={accessibilityLabel ?? CHANNEL_BADGE_LABELS[type]}
      accessibilityRole="image"
      accessible
      className={joinClassNames(
        'items-center justify-center rounded-full',
        CHANNEL_BADGE_FILL_CLASSES[type],
        CHANNEL_BADGE_SIZE_CLASSES[size],
        className
      )}
      {...props}
    >
      <Icon color="white" icon={CHANNEL_BADGE_GLYPH} size={CHANNEL_BADGE_ICON_SIZE[size]} />
    </Box>
  );
}
