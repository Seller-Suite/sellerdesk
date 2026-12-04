import type { ReactNode } from 'react';

import { Pressable, type PressableProps } from '../pressable';
import { joinClassNames } from '../utils';

import { ICON_BUTTON_SIZE_CLASSES } from './constants';
import type { IconButtonSize } from './types';

export type IconButtonProps = Omit<PressableProps, 'accessibilityLabel' | 'children'> & {
  accessibilityLabel: string;
  children: ReactNode;
  size?: IconButtonSize;
};

// Renders a circular outlined button for an icon or logo; the accessibility label is required because there is no visible text.
export function IconButton({
  accessibilityLabel,
  children,
  className,
  size = 'md',
  ...props
}: IconButtonProps) {
  return (
    <Pressable
      accessibilityLabel={accessibilityLabel}
      className={joinClassNames(
        'items-center justify-center rounded-full border border-control-border bg-surface',
        ICON_BUTTON_SIZE_CLASSES[size],
        className
      )}
      {...props}
    >
      {children}
    </Pressable>
  );
}
