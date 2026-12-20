import type { ComponentProps } from 'react';
import { Platform, Text as NativeText } from 'react-native';

import { typography, type TypographyVariant } from '@repo/theme';

import { hasAnyClass, joinClassNames } from '../utils';

import { TEXT_COLOR_CLASSES, TEXT_VARIANT_CLASSES } from './constants';

export type TextProps = ComponentProps<typeof NativeText> & {
  variant?: TypographyVariant;
};

// Single-line labels shrink to fit their container and show a trailing ellipsis without changing the text.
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
      ellipsizeMode={props.numberOfLines === 1 ? 'tail' : undefined}
      className={joinClassNames(
        TEXT_VARIANT_CLASSES[variant],
        props.numberOfLines === 1 && 'min-w-0 shrink',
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
