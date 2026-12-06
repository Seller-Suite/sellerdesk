import { emailAddressSchema, type SocialProvider } from '@repo/contracts';
import { Banner, Button, Text, useIsWideLayout } from '@repo/ui';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { View } from 'react-native';

import { AUTH_CENTERED_HEADING_CLASSES } from '../components/authFormShell/constants';
import { AuthLayout } from '../components/authLayout';
import { Wordmark } from '../components/brandHeader';
import { EmailField } from '../components/emailField';
import { SocialAndDividerSection } from '../components/socialAndDividerSection';
import { useSocialSignIn } from '../hooks/useSocialSignIn';
import type { SignInScreenProps } from '../types';
import { describeAuthError, toFieldValidation } from '../utils';

import { AUTH_SCREEN_CONTENT, SIGN_IN_COPY } from './constants';
import { VerifyEmailScreen } from './verifyEmailScreen';

/** Sends a sign-in code and keeps the destination address in memory while the user enters it. */
export function SignInScreen({
  onSendCode,
  onSubmitCode,
  onSignedIn,
  onPasteFromClipboard,
  onSocialSignIn,
  providers,
}: SignInScreenProps) {
  const {
    control,
    formState: { isSubmitting },
    handleSubmit,
  } = useForm({ defaultValues: { email: '' } });
  const [notice, setNotice] = useState<string>();
  const [sentTo, setSentTo] = useState<string>();
  const social = useSocialSignIn(providers, onSocialSignIn);
  const isWide = useIsWideLayout();
  const isSubmitBlocked = isSubmitting || social.pendingProvider !== undefined;
  const bannerMessage = notice ?? social.error;

  // Opens code entry only after the API accepts the delivery request.
  const sendCode = handleSubmit(async ({ email }) => {
    if (isSubmitBlocked) return;
    setNotice(undefined);
    const address = emailAddressSchema.parse(email);
    const result = await onSendCode(address);
    if (result.ok) setSentTo(address);
    else setNotice(describeAuthError(result.error));
  });

  /** Starts social sign-in and clears any previously displayed email error. */
  async function selectSocialProvider(provider: SocialProvider) {
    setNotice(undefined);
    await social.signInWith(provider);
  }

  if (sentTo) {
    return (
      <VerifyEmailScreen
        email={sentTo}
        heading={SIGN_IN_COPY.codeHeading}
        submitLabel={SIGN_IN_COPY.submitCode}
        backLabel={SIGN_IN_COPY.changeEmail}
        onBack={() => setSentTo(undefined)}
        onResend={() => onSendCode(sentTo)}
        onVerify={(code) => onSubmitCode({ email: sentTo, code })}
        onVerified={onSignedIn}
        onPasteFromClipboard={onPasteFromClipboard}
      />
    );
  }

  return (
    <AuthLayout formWidth="wide" intro={AUTH_SCREEN_CONTENT.signIn.intro}>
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
            {SIGN_IN_COPY.heading}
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
          name="email"
          render={({ field, fieldState }) => (
            <EmailField
              disabled={isSubmitting}
              error={fieldState.error?.message}
              label={SIGN_IN_COPY.emailLabel}
              onBlur={field.onBlur}
              onChangeText={field.onChange}
              onSubmitEditing={isSubmitBlocked ? undefined : sendCode}
              returnKeyType="go"
              value={field.value}
            />
          )}
          rules={{ validate: (value) => toFieldValidation(emailAddressSchema.safeParse(value)) }}
        />
        <View className="w-full pt-6">
          <Button
            disabled={isSubmitBlocked}
            label={SIGN_IN_COPY.sendCode}
            loading={isSubmitting}
            onPress={sendCode}
          />
        </View>
      </View>
    </AuthLayout>
  );
}
