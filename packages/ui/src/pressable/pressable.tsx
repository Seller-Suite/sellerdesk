import type { ComponentProps } from 'react';
import { Pressable as NativePressable } from 'react-native';

import { joinClassNames } from '../utils';

// dimWhenDisabled defaults to true; a component with its own disabled look passes false to drop the generic dim.
export type PressableProps = ComponentProps<typeof NativePressable> & {
  dimWhenDisabled?: boolean;
};

// Wraps a native Pressable with default button role and shared pressed and disabled classes.
export function Pressable({
  accessibilityRole = 'button',
  className,
  dimWhenDisabled = true,
  disabled = false,
  ...props
}: PressableProps) {
  return (
    <NativePressable
      accessibilityRole={accessibilityRole}
      className={joinClassNames(
        'active:opacity-80',
        dimWhenDisabled && 'disabled:opacity-50',
        className
      )}
      disabled={disabled}
      {...props}
    />
  );
}
