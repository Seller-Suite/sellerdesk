import type { ComponentProps, Ref } from 'react';
import { TextInput as NativeTextInput } from 'react-native';

import { useFormFieldContext } from '../formField/formFieldContext';
import { joinClassNames } from '../utils';
import { useThemeColor } from '../themeColor';

// Chooses the outline classes: invalid wins, then the control-border option, then the default border.
function resolveRestingBorderClasses(
  isInvalid: boolean,
  borderToken: 'border' | 'controlBorder'
): string {
  if (isInvalid) return 'border-danger focus:border-danger';
  return borderToken === 'controlBorder'
    ? 'border-control-border focus:border-focus'
    : 'border-border focus:border-focus';
}

// Chooses the size and typography classes: the default field, or the 56px digit box of a verification code.
function resolveSizeClasses(variant: 'field' | 'digit'): string {
  return variant === 'digit'
    ? 'h-14 rounded-sm border bg-surface p-0 text-center font-inter-semibold text-title text-muted placeholder:text-muted'
    : 'h-12 rounded-sm border-[0.8px] bg-surface p-2 font-inter text-[16px] leading-5 text-muted placeholder:text-muted lg:border lg:font-inter-semibold lg:text-label';
}

// The ref is declared explicitly because the native class props do not include it; React 19 passes it as a prop.
export type TextInputProps = ComponentProps<typeof NativeTextInput> & {
  invalid?: boolean;
  /** Resting outline: the default border token, or controlBorder for the recovery frames in dark mode. */
  borderToken?: 'border' | 'controlBorder';
  /** Size: field is the standard 48px input; digit is the 56px box used for each digit of a code. */
  variant?: 'field' | 'digit';
  ref?: Ref<NativeTextInput>;
};

// Renders a bordered text field; inside a FormField the visible label names it unless accessibilityLabel is given.
// Invalid switches to the danger border and announces the error to assistive technology.
export function TextInput({
  accessibilityHint,
  accessibilityLabel,
  accessibilityLabelledBy,
  accessibilityState,
  borderToken = 'border',
  className,
  editable = true,
  invalid = false,
  selectionColor,
  variant = 'field',
  ...props
}: TextInputProps) {
  const fieldContext = useFormFieldContext();
  const isInvalid = invalid || Boolean(fieldContext?.error);
  const defaultSelectionColor = useThemeColor('primary');
  // Inside a FormField the error message is the hint; otherwise a generic invalid hint is used.
  const defaultHint = isInvalid ? (fieldContext?.error ?? 'Invalid entry') : fieldContext?.hint;

  // iOS ignores accessibilityLabelledBy, so the visible FormField label is also passed as the name; a caller's value wins.
  return (
    <NativeTextInput
      accessibilityHint={accessibilityHint ?? defaultHint}
      accessibilityLabel={accessibilityLabel ?? fieldContext?.label}
      accessibilityLabelledBy={
        accessibilityLabelledBy ?? (accessibilityLabel == null ? fieldContext?.labelId : undefined)
      }
      accessibilityState={{
        ...accessibilityState,
        disabled: !editable,
      }}
      className={joinClassNames(
        resolveSizeClasses(variant),
        resolveRestingBorderClasses(isInvalid, borderToken),
        !editable && 'opacity-60',
        className
      )}
      editable={editable}
      selectionColor={selectionColor ?? defaultSelectionColor}
      {...props}
    />
  );
}
