import type { ComponentProps } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView } from 'react-native';

import { joinClassNames } from '../utils';

import { resolveKeyboardBehavior } from './utils';

export type ScreenProps = ComponentProps<typeof ScrollView> & {
  contentContainerClassName?: string;
  /** Transparent root and no default content gap or padding, so the caller paints the background and sets the spacing. */
  plain?: boolean;
};

// Scrollable page with keyboard avoidance on iOS; the iOS safe-area inset comes from automatic content insets.
// By default the page paints the background and spaces its content at 24px; plain hands both to the caller.
export function Screen({
  className,
  contentContainerClassName,
  contentContainerStyle,
  contentInsetAdjustmentBehavior = 'automatic',
  keyboardShouldPersistTaps = 'handled',
  plain = false,
  ...props
}: ScreenProps) {
  return (
    <KeyboardAvoidingView
      behavior={resolveKeyboardBehavior(Platform.OS)}
      className={plain ? 'flex-1' : 'flex-1 bg-background'}
    >
      <ScrollView
        className={joinClassNames('flex-1', className)}
        contentContainerClassName={joinClassNames(
          plain ? undefined : 'grow gap-6 p-6',
          contentContainerClassName
        )}
        contentContainerStyle={contentContainerStyle}
        contentInsetAdjustmentBehavior={contentInsetAdjustmentBehavior}
        keyboardShouldPersistTaps={keyboardShouldPersistTaps}
        {...props}
      />
    </KeyboardAvoidingView>
  );
}
