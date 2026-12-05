import {
  FormField,
  Pressable,
  PasswordInput,
  Text,
  type PasswordToggleMode,
  type TextInputProps,
} from '@repo/ui';
import { useState } from 'react';

import {
  PASSWORD_LABEL_TOGGLE_HIDE_NAME,
  PASSWORD_LABEL_TOGGLE_HIT_SLOP,
  PASSWORD_LABEL_TOGGLE_SHOW_NAME,
} from './constants';

/** Where the show/hide control sits: an icon or text inside the input, or a Show/Hide link on the label row (the Figma recovery frames). */
export type PasswordFieldToggleMode = Exclude<PasswordToggleMode, 'none'> | 'label';

export type PasswordFieldProps = {
  label: string;
  value: string;
  onChangeText: (text: string) => void;
  onBlur?: () => void;
  error?: string;
  hint?: string;
  invalid?: boolean;
  disabled?: boolean;
  autoComplete?: 'current-password' | 'new-password';
  toggleMode?: PasswordFieldToggleMode;
  /** Resting outline token: controlBorder for the recovery frames, where the input outline is the control colour in dark mode. */
  borderToken?: TextInputProps['borderToken'];
  returnKeyType?: TextInputProps['returnKeyType'];
  onSubmitEditing?: () => void;
};

/** Props for the Show/Hide link on the label row. */
type PasswordLabelToggleProps = {
  isVisible: boolean;
  onToggle: () => void;
};

// Show/Hide text link drawn on the label row; its accessible name says what pressing it will do.
function PasswordLabelToggle({ isVisible, onToggle }: PasswordLabelToggleProps) {
  return (
    <Pressable
      accessibilityLabel={
        isVisible ? PASSWORD_LABEL_TOGGLE_HIDE_NAME : PASSWORD_LABEL_TOGGLE_SHOW_NAME
      }
      accessibilityRole="button"
      className="shrink-0 items-center justify-center"
      hitSlop={PASSWORD_LABEL_TOGGLE_HIT_SLOP}
      onPress={onToggle}
    >
      <Text className="text-primary" variant="label">
        {isVisible ? 'Hide' : 'Show'}
      </Text>
    </Pressable>
  );
}

// Labelled password field with a show and hide control; the toggle is an eye icon, a text link inside the input, or a link on the label row depending on toggleMode.
export function PasswordField({
  autoComplete = 'current-password',
  borderToken,
  disabled = false,
  error,
  hint,
  invalid,
  label,
  onBlur,
  onChangeText,
  onSubmitEditing,
  returnKeyType = 'done',
  toggleMode = 'icon',
  value,
}: PasswordFieldProps) {
  const [isLabelToggleVisible, setIsLabelToggleVisible] = useState(false);
  const isLabelToggle = toggleMode === 'label';

  // Flips the label-row visibility; only used when the toggle sits on the label row.
  function handleLabelToggle() {
    setIsLabelToggleVisible((isVisible) => !isVisible);
  }

  return (
    <FormField
      error={error}
      hint={hint}
      label={label}
      labelAccessory={
        isLabelToggle ? (
          <PasswordLabelToggle isVisible={isLabelToggleVisible} onToggle={handleLabelToggle} />
        ) : undefined
      }
      labelVariant={isLabelToggle ? 'label' : undefined}
    >
      <PasswordInput
        autoCapitalize="none"
        autoComplete={autoComplete}
        autoCorrect={false}
        borderToken={borderToken}
        editable={!disabled}
        invalid={invalid}
        isPasswordVisible={isLabelToggle ? isLabelToggleVisible : undefined}
        onBlur={onBlur}
        onChangeText={onChangeText}
        onSubmitEditing={onSubmitEditing}
        returnKeyType={returnKeyType}
        textContentType={autoComplete === 'new-password' ? 'newPassword' : 'password'}
        toggleMode={isLabelToggle ? 'none' : toggleMode}
        value={value}
      />
    </FormField>
  );
}
