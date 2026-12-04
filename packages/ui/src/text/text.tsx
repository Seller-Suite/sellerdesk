import type { ComponentProps } from 'react';
import { Platform, Text as NativeText } from 'react-native';

import { typography, type TypographyVariant } from '@repo/theme';

import { hasAnyClass, joinClassNames } from '../utils';

import { TEXT_COLOR_CLASSES, TEXT_VARIANT_CLASSES } from './constants';

export type TextProps = ComponentProps<typeof NativeText> & {
  variant?: TypographyVariant;
};

// Renders themed text and gives native an absolute line height from the typography tokens.
export function Text({
  allowFontScaling = true,
  className,
  style,
  variant = 'body',
  ...props
}: TextProps) {
  const hasColorClass = hasAnyClass(className, TEXT_COLOR_CLASSES);

  return (
    <NativeText
      allowFontScaling={allowFontScaling}
      className={joinClassNames(
        TEXT_VARIANT_CLASSES[variant],
        !hasColorClass && 'text-foreground',
        className
      )}
      style={
        Platform.OS === 'web' ? style : [{ lineHeight: typography[variant].lineHeight }, style]
      }
      {...props}
    />
  );
}
