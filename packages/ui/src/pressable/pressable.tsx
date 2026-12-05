import { createPressable } from '@gluestack-ui/core/pressable/creator';
import type { ComponentProps, ComponentPropsWithRef, ComponentType } from 'react';
import { Pressable as NativePressable } from 'react-native';

import { joinClassNames } from '../utils';

// The creator forwards the host view at runtime, while its published ref type uses the props object.
const GluestackPressable = createPressable({ Root: NativePressable }) as ComponentType<
  ComponentPropsWithRef<typeof NativePressable>
>;

// dimWhenDisabled defaults to true; a component with its own disabled look passes false to drop the generic dim.
export type PressableProps = ComponentProps<typeof NativePressable> & {
  dimWhenDisabled?: boolean;
};

// Wraps gluestack Pressable with default button role and shared pressed and disabled classes.
export function Pressable({
  accessibilityRole = 'button',
  className,
  dimWhenDisabled = true,
  disabled = false,
  ...props
}: PressableProps) {
  return (
    <GluestackPressable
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
