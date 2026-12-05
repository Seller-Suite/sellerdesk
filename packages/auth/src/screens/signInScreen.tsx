import {
  AUTH_ERROR_CODES,
  LOCKOUT_SECONDS,
  signInIdentifierSchema,
  signInSchema,
  type SignInInput,
  type SocialProvider,
} from '@repo/contracts';
import { Banner, Button, Text, TextLink, useIsWideLayout } from '@repo/ui';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { View } from 'react-native';

import { AuthLayout } from '../components/authLayout';
import { AUTH_CENTERED_HEADING_CLASSES } from '../components/authFormShell/constants';
import { EmailField } from '../components/emailField';
import { PasswordField } from '../components/passwordField';
import { SocialAndDividerSection } from '../components/socialAndDividerSection';
import { Wordmark } from '../components/brandHeader';
import { useSocialSignIn } from '../hooks/useSocialSignIn';
import type { SignInScreenProps } from '../types';
import {
  describeAuthError,
  formatMinutes,
  toFieldValidation,
  wholeMinutesRoundedUp,
} from '../utils';
import { INVALID_CREDENTIALS_MESSAGE } from '../constants';

import { AUTH_SCREEN_CONTENT, SIGN_IN_COPY } from './constants';

/** Failure shown on the sign-in form; credentialsRejected also marks the fields invalid. */
type SignInNotice = {
  message: string;
  credentialsRejected: boolean;
};

// Sign-in screen: email or username and password, social providers, and the failure, verification and lockout outcomes.
// Desktop and native differ in copy and in the masthead, so the width decides those; spacing lives on each block.
export function SignInScreen({
  onCreateAccount,
  onForgotPassword,
  onSignIn,
  onSignedIn,
  onSocialSignIn,
  onVerificationRequired,
  providers,
}: SignInScreenProps) {
  const {
    control,
    formState: { isSubmitting },
    handleSubmit,
  } = useForm<SignInInput>({ defaultValues: { identifier: '', password: '' } });
  const [notice, setNotice] = useState<SignInNotice>();
  const social = useSocialSignIn(providers, onSocialSignIn);
  const isWide = useIsWideLayout();
  const bannerMessage = notice?.message ?? social.error;
  // Credential submit is blocked while a social request is pending, so the two sign-in paths never overlap.
  const isSocialSignInPending = social.pendingProvider !== undefined;
  const isCredentialSubmitBlocked = isSubmitting || isSocialSignInPending;

  // Signs in with the normalised identifier; an unverified email is handed to verification and every other failure is shown on the form.
  const submitSignIn = handleSubmit(async ({ identifier, password }) => {
    const parsedIdentifier = signInIdentifierSchema.parse(identifier);
    const email = parsedIdentifier.method === 'email' ? parsedIdentifier.email : undefined;
    const normalizedIdentifier =
      parsedIdentifier.method === 'email' ? parsedIdentifier.email : parsedIdentifier.username;
    setNotice(undefined);
    const result = await onSignIn({ identifier: normalizedIdentifier, password });
    if (result.ok) {
      onSignedIn();
      return;
    }
    switch (result.error.code) {
      case AUTH_ERROR_CODES.INVALID_CREDENTIALS:
        setNotice({ message: INVALID_CREDENTIALS_MESSAGE, credentialsRejected: true });
        return;
      case AUTH_ERROR_CODES.EMAIL_NOT_VERIFIED:
        if (email) {
          onVerificationRequired(email);
          return;
        }
        setNotice({ message: describeAuthError(result.error), credentialsRejected: false });
        return;
      case AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS: {
        const waitMinutes = formatMinutes(
          wholeMinutesRoundedUp(result.error.retryAfterSeconds ?? LOCKOUT_SECONDS)
        );
        setNotice({
          message: `Too many attempts. Try again in ${waitMinutes}.`,
          credentialsRejected: false,
        });
        return;
      }
      default:
        setNotice({ message: describeAuthError(result.error), credentialsRejected: false });
    }
  });

  // Starts a social sign-in from a provider button; an earlier form failure is cleared so the provider message is the one shown.
  async function selectSocialProvider(provider: SocialProvider) {
    setNotice(undefined);
    await social.signInWith(provider);
  }

  const content = AUTH_SCREEN_CONTENT.signIn;

  return (
    <AuthLayout formWidth="wide" intro={content.intro}>
      <View className="w-full">
        <View className="w-full items-center gap-6 pb-6">
          {isWide ? (
            <View className="min-h-11 w-full items-center justify-center">
              <Wordmark />
            </View>
          ) : null}
          <Text
            accessibilityRole="header"
            className={AUTH_CENTERED_HEADING_CLASSES}
            variant="heading"
          >
            {isWide ? SIGN_IN_COPY.headingWide : SIGN_IN_COPY.headingNarrow}
          </Text>
        </View>
        <SocialAndDividerSection
          disabled={isSubmitting}
          onSelectProvider={selectSocialProvider}
          pendingProvider={social.pendingProvider}
        />
        {bannerMessage ? (
          <View className="w-full pb-6">
            <Banner tone="error">{bannerMessage}</Banner>
          </View>
        ) : null}
        <Controller
          control={control}
          name="identifier"
          render={({ field, fieldState }) => (
            <EmailField
              autoComplete="username"
              disabled={isSubmitting}
              error={fieldState.error?.message}
              inputMode="text"
              invalid={notice?.credentialsRejected}
              label={SIGN_IN_COPY.identifierLabel}
              onBlur={field.onBlur}
              onChangeText={field.onChange}
              returnKeyType="next"
              value={field.value}
            />
          )}
          rules={{
            validate: (value) => toFieldValidation(signInIdentifierSchema.safeParse(value)),
          }}
        />
        <View className="w-full pt-6">
          <Controller
            control={control}
            name="password"
            render={({ field, fieldState }) => (
              <PasswordField
                autoComplete="current-password"
                disabled={isSubmitting}
                error={fieldState.error?.message}
                invalid={notice?.credentialsRejected}
                label={SIGN_IN_COPY.passwordLabel}
                onBlur={field.onBlur}
                onChangeText={field.onChange}
                onSubmitEditing={isCredentialSubmitBlocked ? undefined : submitSignIn}
                value={field.value}
              />
            )}
            rules={{
              validate: (value) => toFieldValidation(signInSchema.shape.password.safeParse(value)),
            }}
          />
        </View>
        <View className="w-full pt-4 pb-4 lg:pt-6 lg:pb-6">
          <TextLink className="self-end lg:self-start" onPress={onForgotPassword}>
            {SIGN_IN_COPY.forgotPassword}
          </TextLink>
        </View>
        <Button
          disabled={isCredentialSubmitBlocked}
          label={SIGN_IN_COPY.submit}
          loading={isSubmitting}
          onPress={submitSignIn}
        />
        <View className="w-full items-center pt-6">
          {isWide ? (
            <TextLink
              className="text-center"
              onPress={onCreateAccount}
              underline={false}
              variant="label"
            >
              {`${SIGN_IN_COPY.createAccountPrompt} ${SIGN_IN_COPY.createAccountAction}`}
            </TextLink>
          ) : (
            <View className="flex-row flex-wrap items-center justify-center">
              <Text className="text-foreground" variant="bodyCompact">
                {`${SIGN_IN_COPY.createAccountPrompt}  `}
              </Text>
              <TextLink onPress={onCreateAccount} underline={false} variant="label">
                {SIGN_IN_COPY.createAccountAction}
              </TextLink>
            </View>
          )}
        </View>
      </View>
    </AuthLayout>
  );
}
