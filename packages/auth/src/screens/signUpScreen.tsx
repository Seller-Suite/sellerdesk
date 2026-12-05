import {
  AUTH_ERROR_CODES,
  emailAddressSchema,
  newPasswordSchema,
  type SignUpInput,
  type SocialProvider,
} from '@repo/contracts';
import {
  Banner,
  Button,
  FormField,
  PasswordInput,
  Text,
  TextLink,
  useIsWideLayout,
} from '@repo/ui';
import { useState } from 'react';
import { Controller, useForm, type FieldErrors } from 'react-hook-form';
import { View } from 'react-native';

import { AUTH_CENTERED_HEADING_CLASSES } from '../components/authFormShell/constants';
import { Wordmark } from '../components/brandHeader';
import { EmailField } from '../components/emailField';
import { SignUpDivider } from '../components/signUpDivider';
import { SignUpLayout } from '../components/signUpLayout';
import { SocialSignInRow } from '../components/socialSignInRow';
import { COMING_SOON_HINT } from '../constants';
import { useSocialSignIn } from '../hooks/useSocialSignIn';
import type { SignUpScreenProps } from '../types';
import { describeAuthError, ignoreInertLinkPress, toFieldValidation } from '../utils';

import { SIGN_UP_COPY, SIGN_UP_SCREEN_CONTENT, type SignUpContentKey } from './constants';

/** Form values for sign-up; the schema input is email and password, and the display name is server-derived. */
type SignUpFormValues = Pick<SignUpInput, 'email' | 'password'>;

/** Picks the Figma frame for the sign-up state: connection failure, already registered, field errors, or the default. */
function resolveSignUpContentKey(
  isConnectionInterrupted: boolean,
  isEmailRegistered: boolean,
  errors: FieldErrors<SignUpFormValues>
): SignUpContentKey {
  if (isConnectionInterrupted) return 'signUpConnectionInterrupted';
  if (isEmailRegistered) return 'signUpEmailRegistered';
  if (errors.email || errors.password) return 'signUpValidation';
  return 'signUpCreate';
}

// Create-account screen: email and password, social providers, and the already-registered and interrupted-connection states.
// Every block is 24px apart, the banner sits under the provider block, and the intro follows the frame's state.
export function SignUpScreen({
  onForgotPassword,
  onSignIn,
  onSignUp,
  onSocialSignIn,
  onVerificationRequired,
  providers,
}: SignUpScreenProps) {
  const {
    control,
    formState: { errors, isSubmitting },
    handleSubmit,
    setError,
  } = useForm<SignUpFormValues>({
    defaultValues: { email: '', password: '' },
    mode: 'onTouched',
  });
  const [notice, setNotice] = useState<string>();
  const [isConnectionInterrupted, setIsConnectionInterrupted] = useState(false);
  const social = useSocialSignIn(providers, onSocialSignIn);
  const isWide = useIsWideLayout();
  const isEmailRegistered = errors.email?.type === 'server';
  const bannerMessage = notice ?? social.error;
  // Account creation is blocked while a social request is pending, so the two sign-up paths never overlap.
  const isSocialSignUpPending = social.pendingProvider !== undefined;
  const isAccountSubmitBlocked = isSubmitting || isSocialSignUpPending;

  // Creates the account with the normalised email; the already-registered answer is shown on the email field and a lost connection keeps the entries.
  const submitSignUp = handleSubmit(async ({ email, password }) => {
    const normalizedEmail = emailAddressSchema.parse(email);
    setNotice(undefined);
    setIsConnectionInterrupted(false);
    const result = await onSignUp({ email: normalizedEmail, password });
    if (result.ok) {
      onVerificationRequired(normalizedEmail);
      return;
    }
    switch (result.error.code) {
      case AUTH_ERROR_CODES.EMAIL_ALREADY_REGISTERED:
        setError('email', { type: 'server', message: describeAuthError(result.error) });
        return;
      case AUTH_ERROR_CODES.NETWORK_ERROR:
        setIsConnectionInterrupted(true);
        setNotice(describeAuthError(result.error));
        return;
      default:
        setNotice(describeAuthError(result.error));
    }
  });

  // Starts a social sign-up from a provider button; an earlier form failure is cleared so the provider message is the one shown.
  async function selectSocialProvider(provider: SocialProvider) {
    setNotice(undefined);
    await social.signInWith(provider);
  }

  const content =
    SIGN_UP_SCREEN_CONTENT[
      resolveSignUpContentKey(isConnectionInterrupted, isEmailRegistered, errors)
    ];

  return (
    <SignUpLayout intro={content.intro}>
      <View className="w-full gap-6">
        {isWide ? (
          <View className="min-h-11 w-full items-center justify-center">
            <Wordmark />
          </View>
        ) : null}
        <View className="w-full items-center gap-2">
          <Text
            accessibilityRole="header"
            className={AUTH_CENTERED_HEADING_CLASSES}
            variant="heading"
          >
            {isConnectionInterrupted ? SIGN_UP_COPY.connectionHeading : SIGN_UP_COPY.heading}
          </Text>
          {isConnectionInterrupted ? (
            <Text className="text-muted-foreground text-center" variant="body">
              {SIGN_UP_COPY.connectionBody}
            </Text>
          ) : null}
        </View>
        <View className="w-full gap-6">
          <SocialSignInRow
            compact
            disabled={isSubmitting}
            onSelectProvider={selectSocialProvider}
            pendingProvider={social.pendingProvider}
          />
          <SignUpDivider label={SIGN_UP_COPY.dividerLabel} />
        </View>
        {bannerMessage ? (
          <Banner className="p-4" tone="error">
            {bannerMessage}
          </Banner>
        ) : null}
        <View className="w-full gap-6">
          <Controller
            control={control}
            name="email"
            render={({ field, fieldState }) => (
              <EmailField
                disabled={isSubmitting}
                error={fieldState.error?.message}
                errorSize={isEmailRegistered ? 'body' : 'responsive'}
                label={SIGN_UP_COPY.emailLabel}
                labelVariant="label"
                onBlur={field.onBlur}
                onChangeText={field.onChange}
                value={field.value}
              />
            )}
            rules={{
              validate: (value) => toFieldValidation(emailAddressSchema.safeParse(value)),
            }}
          />
          <Controller
            control={control}
            name="password"
            render={({ field, fieldState }) => (
              <FormField
                error={fieldState.error?.message}
                hint={SIGN_UP_COPY.passwordHint}
                label={SIGN_UP_COPY.passwordLabel}
                labelVariant="label"
              >
                <PasswordInput
                  autoCapitalize="none"
                  autoComplete="new-password"
                  autoCorrect={false}
                  editable={!isSubmitting}
                  onBlur={field.onBlur}
                  onChangeText={field.onChange}
                  onSubmitEditing={isAccountSubmitBlocked ? undefined : submitSignUp}
                  returnKeyType="done"
                  textContentType="newPassword"
                  toggleMode="icon"
                  value={field.value}
                />
              </FormField>
            )}
            rules={{
              validate: (value) => toFieldValidation(newPasswordSchema.safeParse(value)),
            }}
          />
        </View>
        <Text className="w-full text-muted-foreground" variant="caption">
          {isWide ? SIGN_UP_COPY.termsPrefix : SIGN_UP_COPY.termsPrefixCompact}{' '}
          <Text
            accessibilityHint={COMING_SOON_HINT}
            accessibilityRole="link"
            className="text-muted-foreground"
            onPress={ignoreInertLinkPress}
            variant="caption"
          >
            {SIGN_UP_COPY.termsOfService}
          </Text>{' '}
          {isWide ? 'and' : '&'}{' '}
          <Text
            accessibilityHint={COMING_SOON_HINT}
            accessibilityRole="link"
            className="text-muted-foreground"
            onPress={ignoreInertLinkPress}
            variant="caption"
          >
            {SIGN_UP_COPY.privacyPolicy}
          </Text>
          .
        </Text>
        {isEmailRegistered ? (
          <Button label={SIGN_UP_COPY.signInInstead} onPress={onSignIn} />
        ) : (
          <Button
            disabled={isAccountSubmitBlocked}
            label={isConnectionInterrupted ? SIGN_UP_COPY.retry : SIGN_UP_COPY.submit}
            loading={isSubmitting}
            onPress={submitSignUp}
          />
        )}
        {isEmailRegistered ? (
          <TextLink
            className="text-center"
            onPress={onForgotPassword}
            underline={false}
            variant="label"
          >
            {SIGN_UP_COPY.forgotPasswordLine}
          </TextLink>
        ) : (
          <TextLink className="text-center" onPress={onSignIn} underline={false} variant="label">
            {SIGN_UP_COPY.alreadyHaveAccountLine}
          </TextLink>
        )}
      </View>
    </SignUpLayout>
  );
}
