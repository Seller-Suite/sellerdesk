import type { KeyboardEvent } from 'react';
import { Platform } from 'react-native';

import { Text, type TextProps } from '../text';
import { joinClassNames } from '../utils';

export type TextLinkProps = TextProps & {
  disabled?: boolean;
  underline?: boolean;
};

// Renders inline link text announced as a link; defaults to semibold label text without underline, and a disabled link keeps its text but ignores presses.
export function TextLink({
  className,
  disabled = false,
  onPress,
  underline = false,
  variant = 'label',
  ...props
}: TextLinkProps) {
  // React Native Web Text handles clicks, so route Enter through the same activation path.
  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'Enter' || event.defaultPrevented || event.target !== event.currentTarget) {
      return;
    }
    event.preventDefault();
    if (!event.repeat) event.currentTarget.click();
  }

  const webProps =
    Platform.OS === 'web' && !disabled && onPress ? { onKeyDown: handleKeyDown } : {};

  return (
    <Text
      accessibilityRole="link"
      accessibilityState={{ disabled }}
      className={joinClassNames(
        'text-primary',
        underline && 'underline',
        disabled && 'opacity-50',
        className
      )}
      onPress={disabled ? undefined : onPress}
      variant={variant}
      {...props}
      {...webProps}
    />
  );
}
