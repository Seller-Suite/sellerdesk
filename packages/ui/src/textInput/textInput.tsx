import type { ComponentProps, Ref } from 'react';
import { TextInput as NativeTextInput } from 'react-native';

import { useFormFieldContext } from '../formField/formFieldContext';
import { joinClassNames } from '../utils';
import { useThemeColor } from '../themeColor';

import {
  TEXT_INPUT_BASE_CLASSES,
  TEXT_INPUT_DISABLED_CLASSES,
  TEXT_INPUT_INVALID_CLASSES,
  TEXT_INPUT_VALID_CLASSES,
} from './constants';

// The ref is declared explicitly because the native class props do not include it; React 19 passes it as a prop.
export type TextInputProps = ComponentProps<typeof NativeTextInput> & {
  invalid?: boolean;
  ref?: Ref<NativeTextInput>;
};

// Renders a bordered text field; inside a FormField the visible label names it unless accessibilityLabel is given.
// Invalid switches to the danger border and announces the error to assistive technology.
export function TextInput({
  accessibilityHint,
  accessibilityLabel,
  accessibilityLabelledBy,
  accessibilityState,
  className,
  editable = true,
  invalid = false,
  selectionColor,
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
        TEXT_INPUT_BASE_CLASSES,
        isInvalid ? TEXT_INPUT_INVALID_CLASSES : TEXT_INPUT_VALID_CLASSES,
        !editable && TEXT_INPUT_DISABLED_CLASSES,
        className
      )}
      editable={editable}
      selectionColor={selectionColor ?? defaultSelectionColor}
      {...props}
    />
  );
}
