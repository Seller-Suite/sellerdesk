import type { ComponentProps, Ref } from 'react';
import { Platform, TextInput as NativeTextInput } from 'react-native';

import { useFormFieldContext } from '../formField/formFieldContext';
import { joinClassNames } from '../utils';
import { useThemeColor } from '../themeColor';

// Chooses the outline classes: invalid wins, then the control-border option, then the default border.
function resolveRestingBorderClasses(isInvalid: boolean, borderToken: 'border' | 'input'): string {
  if (isInvalid) return 'border-destructive focus:border-destructive';
  return borderToken === 'input'
    ? 'border-input focus:border-ring'
    : 'border-border focus:border-ring';
}

const SIZE_CLASSES = {
  digit:
    'h-14 rounded-sm border bg-card p-0 text-center font-inter-semibold text-title text-muted-foreground placeholder:text-muted-foreground',
  // Setup-style forms: regular 16px entry text in the foreground colour at every width, with the muted colour kept for the placeholder.
  form: 'h-12 rounded-sm border bg-card px-4 py-2 font-inter text-[16px] leading-5 text-foreground placeholder:text-muted-foreground',
  field:
    'h-12 rounded-sm border-[0.8px] bg-card p-2 font-inter text-[16px] leading-5 text-muted-foreground placeholder:text-muted-foreground lg:border lg:font-inter-semibold lg:text-label',
} as const;

// The ref is declared explicitly because the native class props do not include it; React 19 passes it as a prop.
export type TextInputProps = ComponentProps<typeof NativeTextInput> & {
  invalid?: boolean;
  'aria-required'?: boolean;
  /** Resting outline: the border token, or input (the default for the form variant, matching the select triggers). */
  borderToken?: 'border' | 'input';
  /** Size: field is the standard 48px input; form is the regular-weight 16px entry used in setup forms; digit is the 56px box used for each digit of a code. */
  variant?: keyof typeof SIZE_CLASSES;
  ref?: Ref<NativeTextInput>;
};

// Renders a bordered text field; inside a FormField the visible label names it unless accessibilityLabel is given.
// Invalid switches to the danger border and announces the error to assistive technology.
export function TextInput({
  accessibilityHint,
  accessibilityLabel,
  accessibilityLabelledBy,
  accessibilityState,
  'aria-required': ariaRequired,
  borderToken,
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

  const required = ariaRequired ?? fieldContext?.required;
  const hint = accessibilityHint ?? defaultHint;

  // iOS ignores accessibilityLabelledBy, so the visible FormField label is also passed as the name; a caller's value wins.
  return (
    <NativeTextInput
      {...{ 'aria-required': required }}
      accessibilityHint={
        Platform.OS !== 'web' && required ? ['Required.', hint].filter(Boolean).join(' ') : hint
      }
      accessibilityLabel={accessibilityLabel ?? fieldContext?.label}
      accessibilityLabelledBy={
        accessibilityLabelledBy ?? (accessibilityLabel == null ? fieldContext?.labelId : undefined)
      }
      accessibilityState={{
        ...accessibilityState,
        disabled: !editable,
      }}
      className={joinClassNames(
        SIZE_CLASSES[variant],
        resolveRestingBorderClasses(
          isInvalid,
          borderToken ?? (variant === 'form' ? 'input' : 'border')
        ),
        !editable && 'opacity-60',
        className
      )}
      editable={editable}
      selectionColor={selectionColor ?? defaultSelectionColor}
      {...props}
    />
  );
}
