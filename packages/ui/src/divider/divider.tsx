import type { ComponentProps } from 'react';
import { View } from 'react-native';

import { Text } from '../text';
import { joinClassNames } from '../utils';

export type DividerProps = ComponentProps<typeof View> & {
  label?: string;
};

// Draws a hairline separator, with an optional centred label such as "or continue with email".
export function Divider({ className, label, ...props }: DividerProps) {
  if (!label) {
    return <DividerLine className={joinClassNames('w-full', className)} {...props} />;
  }

  return (
    <View
      className={joinClassNames('h-[23px] flex-row items-center gap-2 lg:gap-4', className)}
      {...props}
    >
      <DividerLine className="flex-1" />
      <Text className="text-muted-foreground lg:text-body" variant="bodyCompact">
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
      className={joinClassNames('h-px bg-border', className)}
      importantForAccessibility="no-hide-descendants"
      {...props}
    />
  );
}
