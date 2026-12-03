import type { ComponentProps } from 'react';
import { Text as NativeText } from 'react-native';

import type { TypographyVariant } from '@repo/theme';

import { hasAnyClass, joinClassNames } from '../utils';

import { TEXT_COLOR_CLASSES, TEXT_DEFAULT_COLOR_CLASS, TEXT_VARIANT_CLASSES } from './constants';

export type TextProps = ComponentProps<typeof NativeText> & {
  variant?: TypographyVariant;
};

// Renders text with a typography variant and the default colour unless className sets one.
export function Text({
  allowFontScaling = true,
  className,
  variant = 'body',
  ...props
}: TextProps) {
  const hasColorClass = hasAnyClass(className, TEXT_COLOR_CLASSES);

  return (
    <NativeText
      allowFontScaling={allowFontScaling}
      className={joinClassNames(
        TEXT_VARIANT_CLASSES[variant],
        !hasColorClass && TEXT_DEFAULT_COLOR_CLASS,
        className
      )}
      {...props}
    />
  );
}
