import type { ComponentPropsWithRef } from 'react';
import { View } from 'react-native';

export type BoxProps = ComponentPropsWithRef<typeof View>;

// Adapts gluestack-ui v5 Box with its empty base style and forwards the native view props and ref.
export function Box({ ref, ...props }: BoxProps) {
  return <View {...props} ref={ref} />;
}
