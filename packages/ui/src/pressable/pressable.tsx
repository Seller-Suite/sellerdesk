import type { ComponentProps } from 'react';
import { Pressable as NativePressable } from 'react-native';

import { joinClassNames } from '../utils';

import { PRESSABLE_STATE_CLASSES } from './constants';

export type PressableProps = ComponentProps<typeof NativePressable>;

// Wraps a native Pressable with default button role and shared pressed and disabled classes.
export function Pressable({
  accessibilityRole = 'button',
  className,
  disabled = false,
  ...props
}: PressableProps) {
  return (
    <NativePressable
      accessibilityRole={accessibilityRole}
      className={joinClassNames(PRESSABLE_STATE_CLASSES, className)}
      disabled={disabled}
      {...props}
    />
  );
}
