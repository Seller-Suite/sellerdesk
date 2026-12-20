import { Box, type BoxProps } from '../box';
import { joinClassNames } from '../utils';

import { CARD_SHADOW_CLASSES } from './constants';

export type CardProps = BoxProps & {
  elevated?: boolean;
};

// Adapts the gluestack Card surface with SellerDesk spacing, border and elevation.
export function Card({ className, elevated = false, ...props }: CardProps) {
  return (
    <Box
      className={joinClassNames(
        'gap-4 rounded-lg border border-border bg-card p-6 web:lg:p-4',
        elevated ? CARD_SHADOW_CLASSES.elevated : CARD_SHADOW_CLASSES.flat,
        className
      )}
      {...props}
    />
  );
}
