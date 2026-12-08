import type { ReactNode } from 'react';

import { Box } from '../box';
import { Pressable, type PressableProps } from '../pressable';
import { Text } from '../text';
import { joinClassNames } from '../utils';

import {
  LIST_ROW_CLASSES,
  LIST_ROW_SELECTED_CLASSES,
  LIST_ROW_SLOT_CLASSES,
  LIST_ROW_TEXT_CLASSES,
  LIST_ROW_TRAILING_CLASSES,
} from './constants';

export type ListRowProps = Omit<
  PressableProps,
  'accessibilityRole' | 'accessibilityState' | 'children' | 'onPress'
> & {
  /** Overrides the accessible name; by default it is the title, then the subtitle. */
  accessibilityLabel?: string;
  /** Leading slot, for example an avatar. */
  leading?: ReactNode;
  onPress: () => void;
  selected?: boolean;
  subtitle?: string;
  title: string;
  /** Trailing slot, for example a time or an unread badge. */
  trailing?: ReactNode;
};

// Builds the default accessible name for a row from its title and optional subtitle.
function buildRowAccessibleLabel(title: string, subtitle: string | undefined): string {
  return subtitle ? `${title}, ${subtitle}` : title;
}

// Renders a pressable list row with optional leading and trailing slots, a truncated title and subtitle, and a selected surface.
// The row is a button with a selected state, and its height is at least 44 pt.
export function ListRow({
  accessibilityLabel,
  className,
  leading,
  onPress,
  selected = false,
  subtitle,
  title,
  trailing,
  ...props
}: ListRowProps) {
  return (
    <Pressable
      {...props}
      accessibilityLabel={accessibilityLabel ?? buildRowAccessibleLabel(title, subtitle)}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      className={joinClassNames(LIST_ROW_CLASSES, selected && LIST_ROW_SELECTED_CLASSES, className)}
      onPress={onPress}
    >
      {leading ? <Box className={LIST_ROW_SLOT_CLASSES}>{leading}</Box> : null}
      <Box className={LIST_ROW_TEXT_CLASSES}>
        <Text className="text-foreground" numberOfLines={1} variant="label">
          {title}
        </Text>
        {subtitle ? (
          <Text className="text-muted-foreground" numberOfLines={1} variant="caption">
            {subtitle}
          </Text>
        ) : null}
      </Box>
      {trailing ? <Box className={LIST_ROW_TRAILING_CLASSES}>{trailing}</Box> : null}
    </Pressable>
  );
}
