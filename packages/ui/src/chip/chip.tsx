import { Box } from '../box';
import { Icon } from '../icon';
import { Pressable } from '../pressable';
import { Text } from '../text';
import { joinClassNames } from '../utils';

import {
  CHIP_INTERACTIVE_CLASSES,
  CHIP_LABEL_CLASSES,
  CHIP_LABEL_PADDING_CLASSES,
  CHIP_REMOVE_LABEL_PREFIX,
  CHIP_STATIC_CLASSES,
  CHIP_SURFACE_CLASSES,
  CHIP_TOGGLE_CLASSES,
} from './constants';

export type ChipProps = {
  className?: string;
  label: string;
  onPress?: () => void;
  onRemove?: () => void;
  removeLabel?: string;
  selected?: boolean;
};

// Renders a tag or filter chip; onPress makes the label a toggle button with a selected state, and onRemove adds a 44pt remove control.
export function Chip({
  className,
  label,
  onPress,
  onRemove,
  removeLabel,
  selected = false,
}: ChipProps) {
  const chipState = selected ? 'selected' : 'idle';
  const isInteractive = onPress !== undefined || onRemove !== undefined;
  const labelPadding = onRemove
    ? CHIP_LABEL_PADDING_CLASSES.withRemove
    : CHIP_LABEL_PADDING_CLASSES.withoutRemove;
  const labelText = (
    <Text className={CHIP_LABEL_CLASSES[chipState]} variant="label">
      {label}
    </Text>
  );

  return (
    <Box
      className={joinClassNames(
        'flex-row items-center self-start rounded-full border',
        CHIP_SURFACE_CLASSES[chipState],
        isInteractive ? CHIP_INTERACTIVE_CLASSES : CHIP_STATIC_CLASSES,
        className
      )}
    >
      {onPress ? (
        <Pressable
          accessibilityState={{ selected }}
          className={joinClassNames(CHIP_TOGGLE_CLASSES, labelPadding)}
          onPress={onPress}
        >
          {labelText}
        </Pressable>
      ) : (
        <Box className={labelPadding}>{labelText}</Box>
      )}
      {onRemove ? (
        <Pressable
          accessibilityLabel={removeLabel ?? `${CHIP_REMOVE_LABEL_PREFIX}${label}`}
          className="size-11 items-center justify-center"
          onPress={onRemove}
        >
          <Icon color="mutedForeground" icon="close" size={16} />
        </Pressable>
      ) : null}
    </Box>
  );
}
