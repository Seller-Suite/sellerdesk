import { Box } from '../box';
import { Icon } from '../icon';
import { IconButton } from '../iconButton';
import { Text } from '../text';

import { OVERLAY_HEADER_CLASSES } from './constants';
import type { OverlayHeaderProps } from './types';

// Title row shared by Modal and BottomSheet; the title is a heading and the close button is a 44 pt labelled control.
export function OverlayHeader({ title, headingRef, closeLabel, onClose }: OverlayHeaderProps) {
  return (
    <Box className={OVERLAY_HEADER_CLASSES}>
      {/* The accessible wrapper groups the title into one heading and is the native focus target. */}
      <Box accessibilityRole="header" accessible className="flex-1" ref={headingRef}>
        <Text variant="title">{title}</Text>
      </Box>
      <IconButton accessibilityLabel={closeLabel} onPress={onClose} size="sm">
        <Icon icon="close" size={20} />
      </IconButton>
    </Box>
  );
}
