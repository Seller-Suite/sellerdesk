import { ActivityIndicator } from 'react-native';

import { joinClassNames } from '../utils';
import { Pressable, type PressableProps } from '../pressable';
import { Text } from '../text';
import { useThemeColor } from '../themeColor';

import {
  BUTTON_DISABLED_SPINNER_TOKEN,
  BUTTON_DISABLED_VARIANT_CLASSES,
  BUTTON_LABEL_CLASSES,
  BUTTON_SIZE_CLASSES,
  BUTTON_SPINNER_TOKEN,
  BUTTON_VARIANT_CLASSES,
} from './constants';
import type { ButtonBorderToken, ButtonSize, ButtonVariant } from './types';

export type { ButtonBorderToken, ButtonSize, ButtonVariant } from './types';

// dimWhenDisabled is fixed by Button, which uses its own muted disabled look instead of the generic dim.
export type ButtonProps = Omit<
  PressableProps,
  'accessibilityState' | 'children' | 'dimWhenDisabled'
> & {
  label: string;
  loading?: boolean;
  size?: ButtonSize;
  variant?: ButtonVariant;
  /** Primary outline: primaryEdge (default) or controlBorder, which the recovery frames use in dark mode. */
  borderToken?: ButtonBorderToken;
};

// Picks the enabled fill and outline; only the primary variant has a control-border option.
function resolveEnabledVariantClasses(variant: ButtonVariant, borderToken: ButtonBorderToken) {
  return variant === 'primary' && borderToken === 'controlBorder'
    ? 'bg-primary border-control-border'
    : BUTTON_VARIANT_CLASSES[variant];
}

// Renders a labelled button; disabled uses the muted look, and loading shows a spinner in the variant colours while blocking presses.
export function Button({
  accessibilityLabel,
  borderToken = 'primaryEdge',
  className,
  disabled = false,
  label,
  loading = false,
  size = 'md',
  variant = 'primary',
  ...props
}: ButtonProps) {
  const isInteractionBlocked = disabled || loading;
  // Only a disabled button takes the muted look; a loading button keeps its brand fill and spinner.
  const spinnerColor = useThemeColor(
    disabled ? BUTTON_DISABLED_SPINNER_TOKEN : BUTTON_SPINNER_TOKEN[variant]
  );

  return (
    <Pressable
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ busy: loading, disabled: isInteractionBlocked }}
      className={joinClassNames(
        'flex-row items-center justify-center gap-2 rounded-sm border px-4',
        disabled
          ? BUTTON_DISABLED_VARIANT_CLASSES[variant]
          : resolveEnabledVariantClasses(variant, borderToken),
        BUTTON_SIZE_CLASSES[size],
        className
      )}
      disabled={isInteractionBlocked}
      dimWhenDisabled={false}
      {...props}
    >
      {loading ? <ActivityIndicator color={spinnerColor} /> : null}
      <Text
        className={joinClassNames(
          'lg:text-label',
          disabled ? 'text-muted' : BUTTON_LABEL_CLASSES[variant]
        )}
        variant="labelLarge"
      >
        {label}
      </Text>
    </Pressable>
  );
}
