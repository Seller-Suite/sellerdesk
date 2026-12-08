import { Box, type BoxProps } from '../box';
import { Icon } from '../icon';
import { IconButton } from '../iconButton';
import { Text } from '../text';
import { joinClassNames } from '../utils';

import {
  TOAST_ANNOUNCEMENT_BY_TONE,
  TOAST_DISMISS_LABEL,
  TOAST_ICON_BY_TONE,
  TOAST_ICON_COLOR_BY_TONE,
  TOAST_TONE_CLASSES,
} from './constants';
import type { ToastTone } from './types';

export type { ToastTone } from './types';

export type ToastProps = Omit<BoxProps, 'children'> & {
  dismissLabel?: string;
  message: string;
  onDismiss: () => void;
  tone?: ToastTone;
};

// Renders one toast: a tinted card whose message is a live region, with a 44pt dismiss button beside it.
export function Toast({
  className,
  dismissLabel = TOAST_DISMISS_LABEL,
  message,
  onDismiss,
  tone = 'info',
  ...props
}: ToastProps) {
  const announcement = TOAST_ANNOUNCEMENT_BY_TONE[tone];

  return (
    <Box
      className={joinClassNames(
        'w-full max-w-md flex-row items-center gap-3 rounded-md border border-border p-3',
        TOAST_TONE_CLASSES[tone],
        className
      )}
      {...props}
    >
      <Box
        accessibilityLabel={message}
        accessibilityLiveRegion={announcement.liveRegion}
        accessibilityRole={announcement.role}
        accessible
        className="flex-1 flex-row items-center gap-3"
      >
        <Icon color={TOAST_ICON_COLOR_BY_TONE[tone]} icon={TOAST_ICON_BY_TONE[tone]} size={20} />
        <Text className="flex-1 text-foreground" variant="bodyCompact">
          {message}
        </Text>
      </Box>
      <IconButton accessibilityLabel={dismissLabel} onPress={onDismiss} size="sm">
        <Icon color="mutedForeground" icon="close" size={20} />
      </IconButton>
    </Box>
  );
}
