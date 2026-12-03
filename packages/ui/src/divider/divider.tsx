import type { ComponentProps } from 'react';
import { View } from 'react-native';

import { Text } from '../text';
import { joinClassNames } from '../utils';

import { DIVIDER_LINE_CLASSES, DIVIDER_ROW_CLASSES } from './constants';

export type DividerProps = ComponentProps<typeof View> & {
  label?: string;
};

// Draws a hairline separator, with an optional centred label such as "or continue with email".
export function Divider({ className, label, ...props }: DividerProps) {
  if (!label) {
    return <DividerLine className={joinClassNames('w-full', className)} {...props} />;
  }

  return (
    <View className={joinClassNames(DIVIDER_ROW_CLASSES, className)} {...props}>
      <DividerLine className="flex-1" />
      <Text className="text-muted" variant="bodyCompact">
        {label}
      </Text>
      <DividerLine className="flex-1" />
    </View>
  );
}

// Decorative hairline segment; hidden from assistive technology because the label carries the meaning.
function DividerLine({ className, ...props }: ComponentProps<typeof View>) {
  return (
    <View
      accessibilityElementsHidden
      className={joinClassNames(DIVIDER_LINE_CLASSES, className)}
      importantForAccessibility="no-hide-descendants"
      {...props}
    />
  );
}
