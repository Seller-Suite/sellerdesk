import { Text, type TextProps } from '../text';
import { joinClassNames } from '../utils';

import {
  TEXT_LINK_CLASSES,
  TEXT_LINK_DISABLED_CLASSES,
  TEXT_LINK_UNDERLINE_CLASSES,
} from './constants';

export type TextLinkProps = TextProps & {
  disabled?: boolean;
  underline?: boolean;
};

// Renders inline link text announced as a link; a disabled link keeps its text but ignores presses.
export function TextLink({
  className,
  disabled = false,
  onPress,
  underline = true,
  variant = 'bodyCompact',
  ...props
}: TextLinkProps) {
  return (
    <Text
      accessibilityRole="link"
      accessibilityState={{ disabled }}
      className={joinClassNames(
        TEXT_LINK_CLASSES,
        underline && TEXT_LINK_UNDERLINE_CLASSES,
        disabled && TEXT_LINK_DISABLED_CLASSES,
        className
      )}
      onPress={disabled ? undefined : onPress}
      variant={variant}
      {...props}
    />
  );
}
