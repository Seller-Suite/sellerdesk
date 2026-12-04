import {
  AUTH_ERROR_CODES,
  newPasswordSchema,
  PASSWORD_MISMATCH_MESSAGE,
  type AuthErrorCode,
  type ResetPasswordInput,
} from '@repo/contracts';
import { Banner, Button, Text } from '@repo/ui';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';

import { AuthFormShell } from '../components/authFormShell';
import { AuthLayout } from '../components/authLayout';
import { BackLink } from '../components/backLink';
import { PasswordField } from '../components/passwordField';
import { RESET_CODE_INVALID_MESSAGE } from '../constants';
import type { ResetPasswordScreenProps } from '../types';
import { describeAuthError, toFieldValidation } from '../utils';

import { AUTH_SCREEN_CONTENT, RESET_PASSWORD_COPY } from './constants';

/** Form values for the new password: the password and its confirmation. */
type ResetPasswordFormValues = Pick<ResetPasswordInput, 'newPassword' | 'confirmPassword'>;

/** Screen copy for failures that come from the code: an expired or wrong code both mean the reset must start again. */
const RESET_ERROR_OVERRIDES: Partial<Record<AuthErrorCode, string>> = {
  [AUTH_ERROR_CODES.INVALID_CODE]: RESET_CODE_INVALID_MESSAGE,
  [AUTH_ERROR_CODES.CODE_EXPIRED]: RESET_CODE_INVALID_MESSAGE,
};

// Sets a new password after the recovery code is accepted; the confirmation must match, and the other sessions are signed out on success.
export function ResetPasswordScreen({
  onBack,
  onPasswordUpdated,
  onReset,
}: ResetPasswordScreenProps) {
  const {
    control,
    formState: { isSubmitting },
    handleSubmit,
  } = useForm<ResetPasswordFormValues>({
    defaultValues: { newPassword: '', confirmPassword: '' },
  });
  const [notice, setNotice] = useState<string>();
  const content = AUTH_SCREEN_CONTENT.resetPassword;

  // Submits the new password pair and moves on when the server accepts it; failures are mapped to the copy for this form.
  const submitReset = handleSubmit(async ({ confirmPassword, newPassword }) => {
    setNotice(undefined);
    const result = await onReset({ newPassword, confirmPassword });
    if (result.ok) {
      onPasswordUpdated();
      return;
    }
    setNotice(describeAuthError(result.error, RESET_ERROR_OVERRIDES));
  });

  return (
    <AuthLayout geometry="copyPanel" intro={content.intro}>
      <AuthFormShell
        banner={notice ? <Banner tone="error">{notice}</Banner> : undefined}
        footer={
          <Text className="text-muted" variant="bodyCompact">
            {RESET_PASSWORD_COPY.sessionNote}
          </Text>
        }
        heading={RESET_PASSWORD_COPY.heading}
        leading={<BackLink label={RESET_PASSWORD_COPY.backLabel} onPress={onBack} />}
        spacing="loose"
        subtitle={
          <Text className="text-muted" variant="body">
            {RESET_PASSWORD_COPY.body}
          </Text>
        }
      >
        <Controller
          control={control}
          name="newPassword"
          render={({ field, fieldState }) => (
            <PasswordField
              autoComplete="new-password"
              borderToken="controlBorder"
              disabled={isSubmitting}
              error={fieldState.error?.message}
              hint={RESET_PASSWORD_COPY.passwordHint}
              label={RESET_PASSWORD_COPY.newPasswordLabel}
              onBlur={field.onBlur}
              onChangeText={field.onChange}
              toggleMode="label"
              value={field.value}
            />
          )}
          rules={{
            validate: (value) => toFieldValidation(newPasswordSchema.safeParse(value)),
          }}
        />
        <Controller
          control={control}
          name="confirmPassword"
          render={({ field, fieldState }) => (
            <PasswordField
              autoComplete="new-password"
              borderToken="controlBorder"
              disabled={isSubmitting}
              error={fieldState.error?.message}
              label={RESET_PASSWORD_COPY.confirmPasswordLabel}
              onBlur={field.onBlur}
              onChangeText={field.onChange}
              onSubmitEditing={submitReset}
              toggleMode="label"
              value={field.value}
            />
          )}
          rules={{
            validate: (value, formValues) =>
              value === formValues.newPassword ? true : PASSWORD_MISMATCH_MESSAGE,
          }}
        />
        <Button
          borderToken="controlBorder"
          disabled={isSubmitting}
          label={RESET_PASSWORD_COPY.submit}
          loading={isSubmitting}
          onPress={submitReset}
        />
      </AuthFormShell>
    </AuthLayout>
  );
}
