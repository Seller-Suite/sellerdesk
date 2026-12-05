import type { ComponentProps } from 'react';
import { View } from 'react-native';

import { joinClassNames } from '../utils';

import { CARD_SHADOW_CLASSES } from './constants';

export type CardProps = ComponentProps<typeof View> & {
  elevated?: boolean;
};

// Renders a bordered surface container; elevated switches to the larger shadow.
export function Card({ className, elevated = false, ...props }: CardProps) {
  return (
    <View
      className={joinClassNames(
        'gap-4 rounded-lg border border-border bg-surface p-6',
        elevated ? CARD_SHADOW_CLASSES.elevated : CARD_SHADOW_CLASSES.flat,
        className
      )}
      {...props}
    />
  );
}
