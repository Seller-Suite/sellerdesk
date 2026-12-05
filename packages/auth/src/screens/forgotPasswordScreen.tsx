import { emailAddressSchema, type ResetPasswordInput } from '@repo/contracts';
import { Banner, Button, FormField, Text, TextInput } from '@repo/ui';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';

import { AuthFormShell } from '../components/authFormShell';
import { AuthLayout } from '../components/authLayout';
import { BackLink } from '../components/backLink';
import type { ForgotPasswordScreenProps } from '../types';
import { describeAuthError, toFieldValidation } from '../utils';

import {
  AUTH_SCREEN_CONTENT,
  FORGOT_PASSWORD_COPY,
  RECOVERY_BACK_LINK_HIT_SLOP,
} from './constants';

/** Form values for the recovery request: only the email address. */
type ForgotPasswordFormValues = Pick<ResetPasswordInput, 'email'>;

// Recovery request: asks for the email and moves on to the code. The copy never reveals whether the account exists.
// Uses the copy-panel layout and a 14px label, matching the Figma recovery frames on web and native.
export function ForgotPasswordScreen({
  initialEmail,
  onBack,
  onCodeSent,
  onRequestCode,
}: ForgotPasswordScreenProps) {
  const {
    control,
    formState: { isSubmitting },
    handleSubmit,
  } = useForm<ForgotPasswordFormValues>({ defaultValues: { email: initialEmail ?? '' } });
  const [notice, setNotice] = useState<string>();
  const content = AUTH_SCREEN_CONTENT.forgotPassword;

  // Requests a recovery code for the normalised email and reports the address once the request is accepted.
  const submitRequest = handleSubmit(async ({ email }) => {
    const normalizedEmail = emailAddressSchema.parse(email);
    setNotice(undefined);
    const result = await onRequestCode(normalizedEmail);
    if (result.ok) {
      onCodeSent(normalizedEmail);
      return;
    }
    setNotice(describeAuthError(result.error));
  });

  return (
    <AuthLayout geometry="copyPanel" intro={content.intro}>
      <AuthFormShell
        banner={notice ? <Banner tone="error">{notice}</Banner> : undefined}
        footer={
          <Text className="text-muted-foreground" variant="bodyCompact">
            {FORGOT_PASSWORD_COPY.footnote}
          </Text>
        }
        heading={FORGOT_PASSWORD_COPY.heading}
        leading={
          <BackLink
            hitSlop={RECOVERY_BACK_LINK_HIT_SLOP}
            label={FORGOT_PASSWORD_COPY.backLabel}
            onPress={onBack}
          />
        }
        spacing="loose"
        subtitle={
          <Text className="text-muted-foreground" variant="body">
            {FORGOT_PASSWORD_COPY.body}
          </Text>
        }
      >
        <Controller
          control={control}
          name="email"
          render={({ field, fieldState }) => (
            <FormField
              error={fieldState.error?.message}
              label={FORGOT_PASSWORD_COPY.emailLabel}
              labelVariant="label"
            >
              <TextInput
                autoCapitalize="none"
                autoComplete="email"
                autoCorrect={false}
                borderToken="input"
                editable={!isSubmitting}
                inputMode="email"
                keyboardType="email-address"
                onBlur={field.onBlur}
                onChangeText={field.onChange}
                onSubmitEditing={submitRequest}
                returnKeyType="next"
                textContentType="emailAddress"
                value={field.value}
              />
            </FormField>
          )}
          rules={{
            validate: (value) => toFieldValidation(emailAddressSchema.safeParse(value)),
          }}
        />
        <Button
          borderToken="input"
          disabled={isSubmitting}
          label={FORGOT_PASSWORD_COPY.submit}
          loading={isSubmitting}
          onPress={submitRequest}
        />
      </AuthFormShell>
    </AuthLayout>
  );
}
