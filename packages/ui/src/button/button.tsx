import { ActivityIndicator } from 'react-native';

import { joinClassNames } from '../utils';
import { Pressable, type PressableProps } from '../pressable';
import { Text } from '../text';
import { useThemeColor } from '../themeColor';

import {
  BUTTON_BASE_CLASSES,
  BUTTON_LABEL_CLASSES,
  BUTTON_LABEL_SIZE_CLASSES,
  BUTTON_SIZE_CLASSES,
  BUTTON_SPINNER_TOKEN,
  BUTTON_VARIANT_CLASSES,
} from './constants';
import type { ButtonSize, ButtonVariant } from './types';

export type { ButtonSize, ButtonVariant } from './types';

export type ButtonProps = Omit<PressableProps, 'accessibilityState' | 'children'> & {
  label: string;
  loading?: boolean;
  size?: ButtonSize;
  variant?: ButtonVariant;
};

// Renders a labelled button; loading shows a spinner and blocks presses while the request runs.
export function Button({
  accessibilityLabel,
  className,
  disabled = false,
  label,
  loading = false,
  size = 'md',
  variant = 'primary',
  ...props
}: ButtonProps) {
  const isInteractionBlocked = disabled || loading;
  const spinnerColor = useThemeColor(BUTTON_SPINNER_TOKEN[variant]);

  return (
    <Pressable
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ busy: loading, disabled: isInteractionBlocked }}
      className={joinClassNames(
        BUTTON_BASE_CLASSES,
        BUTTON_VARIANT_CLASSES[variant],
        BUTTON_SIZE_CLASSES[size],
        className
      )}
      disabled={isInteractionBlocked}
      {...props}
    >
      {loading ? <ActivityIndicator color={spinnerColor} /> : null}
      <Text
        className={joinClassNames(BUTTON_LABEL_SIZE_CLASSES, BUTTON_LABEL_CLASSES[variant])}
        variant="label"
      >
        {label}
      </Text>
    </Pressable>
  );
}
