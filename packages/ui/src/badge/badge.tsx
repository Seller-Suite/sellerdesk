import { Box, type BoxProps } from '../box';
import { Text } from '../text';
import { joinClassNames } from '../utils';

import { BADGE_DEFAULT_MAX, BADGE_TEXT_CLASSES, BADGE_TONE_CLASSES } from './constants';
import type { BadgeTone } from './types';
import { formatBadgeCount } from './utils';

export type { BadgeTone } from './types';

export type BadgeProps = Omit<BoxProps, 'children'> & {
  count: number;
  max?: number;
  tone?: BadgeTone;
};

// Renders a count pill that shows max+ above max and renders nothing at zero, so no empty badge appears.
// The count is the accessible label by default; callers can pass a fuller label such as "3 unread conversations".
export function Badge({
  accessibilityLabel,
  className,
  count,
  max = BADGE_DEFAULT_MAX,
  tone = 'primary',
  ...props
}: BadgeProps) {
  const displayText = formatBadgeCount(count, max);

  if (displayText === null) return null;

  return (
    <Box
      accessibilityLabel={accessibilityLabel ?? displayText}
      accessibilityRole="text"
      accessible
      className={joinClassNames(
        'h-6 min-w-6 items-center justify-center rounded-full px-2',
        BADGE_TONE_CLASSES[tone],
        className
      )}
      {...props}
    >
      <Text className={BADGE_TEXT_CLASSES[tone]} variant="label">
        {displayText}
      </Text>
    </Box>
  );
}
