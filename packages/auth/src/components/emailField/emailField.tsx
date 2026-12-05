import { FormField, type FormFieldProps, TextInput, type TextInputProps } from '@repo/ui';

export type EmailFieldProps = {
  label: string;
  /** Label size: the sign-up frames use the 14/19 label, the default is the 16/19 native label. */
  labelVariant?: FormFieldProps['labelVariant'];
  value: string;
  onChangeText: (text: string) => void;
  onBlur?: () => void;
  error?: string;
  /** Error text size passed to the form field; body keeps 14/20 at every width. */
  errorSize?: FormFieldProps['errorSize'];
  hint?: string;
  invalid?: boolean;
  disabled?: boolean;
  autoComplete?: 'email' | 'username';
  inputMode?: 'email' | 'text';
  returnKeyType?: TextInputProps['returnKeyType'];
  onSubmitEditing?: () => void;
};

// Labelled text field for an email address or a sign-in identifier; keyboard type and autofill follow the mode.
export function EmailField({
  autoComplete = 'email',
  disabled = false,
  error,
  errorSize,
  hint,
  inputMode = 'email',
  invalid,
  label,
  labelVariant,
  onBlur,
  onChangeText,
  onSubmitEditing,
  returnKeyType = 'next',
  value,
}: EmailFieldProps) {
  return (
    <FormField
      error={error}
      errorSize={errorSize}
      hint={hint}
      label={label}
      labelVariant={labelVariant}
    >
      <TextInput
        autoCapitalize="none"
        autoComplete={autoComplete}
        autoCorrect={false}
        editable={!disabled}
        inputMode={inputMode}
        invalid={invalid}
        keyboardType={inputMode === 'email' ? 'email-address' : 'default'}
        onBlur={onBlur}
        onChangeText={onChangeText}
        onSubmitEditing={onSubmitEditing}
        returnKeyType={returnKeyType}
        textContentType={inputMode === 'email' ? 'emailAddress' : 'username'}
        value={value}
      />
    </FormField>
  );
}
