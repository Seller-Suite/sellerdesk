import { ChevronRight } from 'lucide-react-native';

import { Box } from '../box';
import { Icon } from '../icon';
import { Pressable } from '../pressable';
import { joinClassNames } from '../utils';

import {
  DIVIDER_HANDLE_DEFAULT_HIDE_LABEL,
  DIVIDER_HANDLE_DEFAULT_SHOW_LABEL,
  DIVIDER_HANDLE_HIT_CLASSES,
  DIVIDER_HANDLE_ICON_SIZE,
  DIVIDER_HANDLE_VISUAL_CLASSES,
} from './constants';
import type { DividerHandleProps } from './types';

export type { DividerHandleProps } from './types';

// Single chevron toggle for the customer panel: an open panel shows a right chevron to collapse it, a closed panel shows a left chevron to reopen it.
export function DividerHandle({
  isOpen,
  onToggle,
  hideLabel = DIVIDER_HANDLE_DEFAULT_HIDE_LABEL,
  showLabel = DIVIDER_HANDLE_DEFAULT_SHOW_LABEL,
  className,
}: DividerHandleProps) {
  return (
    <Pressable
      accessibilityLabel={isOpen ? hideLabel : showLabel}
      accessibilityRole="button"
      className={joinClassNames(DIVIDER_HANDLE_HIT_CLASSES, className)}
      onPress={onToggle}
    >
      <Box className={DIVIDER_HANDLE_VISUAL_CLASSES}>
        <Icon
          color="foreground"
          icon={isOpen ? ChevronRight : 'chevronLeft'}
          size={DIVIDER_HANDLE_ICON_SIZE}
        />
      </Box>
    </Pressable>
  );
}
