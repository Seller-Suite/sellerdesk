import {
  emailAddressSchema,
  newPasswordSchema,
  passwordRequirements,
  usernameSchema,
  type SocialProvider,
} from '@repo/contracts';
import { Button, FormField, Screen, Text, TextInput } from '@repo/ui';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';

type Credentials = { email: string; password: string };
type Registration = Credentials & { name: string };
type AuthScreenProps = {
  signIn: (input: Credentials) => Promise<string | undefined>;
  signUp: (input: Registration) => Promise<string | undefined>;
  onForgotPassword?: () => void;
  onResendVerification?: (email?: string) => void;
  initialNotice?: string;
  providers?: SocialProvider[];
  signInSocial?: (provider: SocialProvider) => Promise<string | undefined>;
};

const providerNames: Record<SocialProvider, string> = {
  google: 'Google',
  facebook: 'Facebook',
};

export function AuthScreen({
  signIn,
  signUp,
  onForgotPassword,
  onResendVerification,
  initialNotice,
  providers,
  signInSocial,
}: AuthScreenProps) {
  const [registering, setRegistering] = useState(false);
  const [verificationEmail, setVerificationEmail] = useState<string>();
  const [pendingProvider, setPendingProvider] = useState<SocialProvider>();
  const identifierLabel = registering ? 'Email' : 'Email or username';
  const [submitError, setSubmitError] = useState<string>();
  const {
    control,
    formState: { errors, isSubmitting },
    handleSubmit,
    reset,
  } = useForm<Registration>({ defaultValues: { email: '', name: '', password: '' } });

  const submit = handleSubmit(async ({ email, name, password }) => {
    setSubmitError(undefined);
    const credentials = { email: email.trim().toLowerCase(), password };

    try {
      const error = registering
        ? await signUp({ ...credentials, name: name.trim() })
        : await signIn(credentials);
      setSubmitError(error);
      if (registering && !error) {
        setVerificationEmail(credentials.email);
        reset();
      }
    } catch {
      setSubmitError('Could not reach SellerDesk. Please try again.');
    }
  });

  if (verificationEmail) {
    return (
      <Screen>
        <Text variant="title">Check your email</Text>
        <Text>
          If an email can be sent to {verificationEmail}, it will contain a link to verify your
          account.
        </Text>
        {onResendVerification ? (
          <Button
            label="Resend verification"
            onPress={() => onResendVerification(verificationEmail)}
          />
        ) : null}
        <Button
          label="Back to sign in"
          onPress={() => {
            setVerificationEmail(undefined);
            setRegistering(false);
          }}
          variant="secondary"
        />
      </Screen>
    );
  }

  return (
    <Screen contentContainerStyle={{ width: '100%', maxWidth: 480, alignSelf: 'center' }}>
      <Text variant="title">
        {registering ? 'Create your SellerDesk account' : 'Sign in to SellerDesk'}
      </Text>

      {initialNotice ? <Text>{initialNotice}</Text> : null}

      {registering ? (
        <FormField error={errors.name?.message} label="Display name">
          <Controller
            control={control}
            name="name"
            rules={{
              validate: (value) =>
                (value.trim().length > 0 && value.trim().length <= 100) ||
                'Enter a display name of 1 to 100 characters.',
            }}
            render={({ field }) => (
              <TextInput
                accessibilityLabel="Display name"
                autoCapitalize="words"
                autoComplete="name"
                invalid={Boolean(errors.name)}
                onBlur={field.onBlur}
                onChangeText={field.onChange}
                value={field.value}
              />
            )}
          />
        </FormField>
      ) : null}

      <FormField error={errors.email?.message} label={identifierLabel}>
        <Controller
          control={control}
          name="email"
          rules={{
            validate: (value) => {
              const result = (
                registering || value.includes('@') ? emailAddressSchema : usernameSchema
              ).safeParse(value);
              return (
                result.success || result.error.issues[0]?.message || 'Enter your email or username.'
              );
            },
          }}
          render={({ field }) => (
            <TextInput
              accessibilityLabel={identifierLabel}
              autoCapitalize="none"
              autoComplete={registering ? 'email' : 'username'}
              autoCorrect={false}
              inputMode={registering ? 'email' : 'text'}
              invalid={Boolean(errors.email)}
              onBlur={field.onBlur}
              onChangeText={field.onChange}
              value={field.value}
            />
          )}
        />
      </FormField>

      <FormField
        error={errors.password?.message}
        hint={registering ? passwordRequirements : undefined}
        label="Password"
      >
        <Controller
          control={control}
          name="password"
          rules={{
            required: 'Enter your password.',
            validate: (value) =>
              !registering || newPasswordSchema.safeParse(value).success || passwordRequirements,
          }}
          render={({ field }) => (
            <TextInput
              accessibilityLabel="Password"
              autoCapitalize="none"
              autoComplete={registering ? 'new-password' : 'current-password'}
              autoCorrect={false}
              invalid={Boolean(errors.password)}
              onBlur={field.onBlur}
              onChangeText={field.onChange}
              onSubmitEditing={() => {
                if (!isSubmitting) void submit();
              }}
              returnKeyType="done"
              secureTextEntry
              value={field.value}
            />
          )}
        />
      </FormField>

      {submitError ? <Text accessibilityRole="alert">{submitError}</Text> : null}

      <Button
        label={registering ? 'Create account' : 'Sign in'}
        loading={isSubmitting}
        onPress={submit}
      />
      <Button
        disabled={isSubmitting}
        label={registering ? 'Back to sign in' : 'Create an account'}
        onPress={() => {
          reset();
          setSubmitError(undefined);
          setRegistering(!registering);
        }}
        variant="secondary"
      />
      {!registering && onForgotPassword ? (
        <Button label="Forgot or set password?" onPress={onForgotPassword} variant="secondary" />
      ) : null}
      {!registering && onResendVerification ? (
        <Button
          label="Resend verification"
          onPress={() => onResendVerification()}
          variant="secondary"
        />
      ) : null}
      {signInSocial
        ? providers?.map((provider) => (
            <Button
              key={provider}
              label={`Continue with ${providerNames[provider]}`}
              loading={pendingProvider === provider}
              disabled={Boolean(pendingProvider) || isSubmitting}
              variant="secondary"
              onPress={async () => {
                setPendingProvider(provider);
                setSubmitError(undefined);
                try {
                  setSubmitError(await signInSocial(provider));
                } catch {
                  setSubmitError('Could not start social sign-in. Please try again.');
                } finally {
                  setPendingProvider(undefined);
                }
              }}
            />
          ))
        : null}
    </Screen>
  );
}
