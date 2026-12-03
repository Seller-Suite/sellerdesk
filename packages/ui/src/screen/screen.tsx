import type { ComponentProps } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView } from 'react-native';

import { joinClassNames } from '../utils';

import { SCREEN_CONTENT_CLASSES, SCREEN_ROOT_CLASSES } from './constants';
import { resolveKeyboardBehavior } from './utils';

export type ScreenProps = ComponentProps<typeof ScrollView> & {
  contentContainerClassName?: string;
};

// Scrollable page with keyboard avoidance on iOS; the iOS safe-area inset comes from automatic content insets.
export function Screen({
  className,
  contentContainerClassName,
  contentContainerStyle,
  contentInsetAdjustmentBehavior = 'automatic',
  keyboardShouldPersistTaps = 'handled',
  ...props
}: ScreenProps) {
  return (
    <KeyboardAvoidingView
      behavior={resolveKeyboardBehavior(Platform.OS)}
      className={SCREEN_ROOT_CLASSES}
    >
      <ScrollView
        className={joinClassNames('flex-1', className)}
        contentContainerClassName={joinClassNames(
          SCREEN_CONTENT_CLASSES,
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
