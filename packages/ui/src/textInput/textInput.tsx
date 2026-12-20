import { createInput } from '@gluestack-ui/core/input/creator';
import { UIIcon } from '@gluestack-ui/core/icon/creator';
import type {
  ComponentProps,
  ComponentPropsWithRef,
  ComponentType,
  PropsWithChildren,
  Ref,
} from 'react';
import { Platform, Pressable, TextInput as NativeTextInput } from 'react-native';

import { useFormFieldContext } from '../formField/formFieldContext';
import { joinClassNames } from '../utils';
import { useThemeColor } from '../themeColor';

// Provides gluestack input context without adding a layout box around the field.
function InputRoot({ children }: PropsWithChildren) {
  return children;
}

// Restores editable and the optional-field announcement at the native input boundary.
function InputHost({
  'aria-required': required,
  readOnly,
  ...props
}: ComponentPropsWithRef<typeof NativeTextInput> & { 'aria-required'?: boolean }) {
  return (
    <NativeTextInput {...props} {...{ 'aria-required': required ?? false }} editable={!readOnly} />
  );
}

const GluestackInput = createInput({
  Root: InputRoot,
  Input: InputHost,
  Slot: Pressable,
  Icon: UIIcon,
});

// Gluestack forwards the field's native ref, but its declaration types that ref as the props object.
const GluestackInputField = GluestackInput.Input as ComponentType<
  ComponentPropsWithRef<typeof NativeTextInput>
>;

// Chooses the outline classes: invalid wins, then the code boxes' dark focus ring, then the control-border option, then the default border.
function resolveRestingBorderClasses(
  isInvalid: boolean,
  borderToken: 'border' | 'input',
  isCodeBox: boolean
): string {
  if (isInvalid) return 'border-destructive focus:border-destructive';
  if (isCodeBox) return 'border-input focus:border-[1.5px] focus:border-foreground';
  return borderToken === 'input'
    ? 'border-input focus:border-ring'
    : 'border-border focus:border-ring';
}

const SIZE_CLASSES = {
  digit:
    'h-14 web:lg:h-10 rounded-sm border bg-card p-0 text-center font-inter-semibold text-title text-muted-foreground placeholder:text-muted-foreground',
  // Sign-in code boxes: regular-weight foreground digits, 48px tall on narrow layouts and 50px on wide native and 40px on desktop, with a 1.5px foreground focus outline.
  code: 'h-12 rounded-sm border bg-card p-0 text-center font-inter text-title text-foreground lg:h-12.5 web:lg:h-10',
  // Setup-style forms: regular 16px entry text in the foreground colour with a compact desktop override, with the muted colour kept for the placeholder.
  form: 'h-12 web:lg:h-10 web:lg:text-body rounded-sm border bg-card px-4 py-2 font-inter text-[16px] leading-5 text-foreground placeholder:text-muted-foreground',
  field:
    'h-12 web:lg:h-10 rounded-sm border-[0.8px] bg-card p-2 font-inter text-[16px] leading-5 text-muted-foreground placeholder:text-muted-foreground lg:border lg:font-inter-semibold lg:text-label',
} as const;

// The ref is declared explicitly because the native class props do not include it; React 19 passes it as a prop.
export type TextInputProps = ComponentProps<typeof NativeTextInput> & {
  invalid?: boolean;
  'aria-required'?: boolean;
  /** Resting outline: the border token, or input (the default for the form variant, matching the select triggers). */
  borderToken?: 'border' | 'input';
  /** Size: field is the standard 48px input; form is the regular-weight 16px entry used in setup forms; digit is the 56px box used for each digit of a code; code is the sign-in code box. */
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
  const label = accessibilityLabel ?? fieldContext?.label;
  const hint = accessibilityHint ?? defaultHint;

  // iOS ignores accessibilityLabelledBy, so the visible FormField label is also passed as the name; a caller's value wins.
  return (
    <GluestackInput isInvalid={isInvalid} isRequired={required}>
      <GluestackInputField
        aria-label={label}
        accessibilityHint={
          Platform.OS !== 'web' && required ? ['Required.', hint].filter(Boolean).join(' ') : hint
        }
        accessibilityLabel={label}
        accessibilityLabelledBy={
          accessibilityLabelledBy ??
          (accessibilityLabel == null ? fieldContext?.labelId : undefined)
        }
        accessibilityState={{
          ...accessibilityState,
          disabled: !editable,
        }}
        className={joinClassNames(
          SIZE_CLASSES[variant],
          resolveRestingBorderClasses(
            isInvalid,
            borderToken ?? (variant === 'form' ? 'input' : 'border'),
            variant === 'code'
          ),
          !editable && 'opacity-60',
          className
        )}
        editable={editable}
        selectionColor={selectionColor ?? defaultSelectionColor}
        {...props}
      />
    </GluestackInput>
  );
}
