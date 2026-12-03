import { emailAddressSchema, newPasswordSchema, passwordRequirements } from '@repo/contracts';
import { Button, FormField, Screen, Text, TextInput } from '@repo/ui';
import { useState } from 'react';

type RecoveryScreenProps = {
  mode: 'verify' | 'forgot' | 'reset';
  initialValue?: string;
  invalidLink?: boolean;
  submit: (value: string) => Promise<string | undefined>;
  onBack: () => void;
};

const copy = {
  verify: {
    title: 'Verify your email',
    action: 'Send verification email',
    success: 'If your account needs verification, check your email for a link.',
  },
  forgot: {
    title: 'Reset or set your password',
    action: 'Send reset link',
    success: 'If an account exists for that email, check your inbox for a reset link.',
  },
  reset: {
    title: 'Reset password',
    action: 'Set new password',
    success: 'Password updated. Sign in using your new password.',
  },
};

export function RecoveryScreen({
  mode,
  initialValue = '',
  invalidLink,
  submit,
  onBack,
}: RecoveryScreenProps) {
  const [value, setValue] = useState(initialValue);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const resetting = mode === 'reset';
  const label = resetting ? 'New password' : 'Email';

  async function handleSubmit() {
    const result = (resetting ? newPasswordSchema : emailAddressSchema).safeParse(value);
    if (!result.success) {
      setError(result.error.issues[0]?.message ?? 'Enter a valid value.');
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const failure = await submit(result.data);
      if (failure) {
        setError(failure);
      } else {
        setValue('');
        setDone(true);
      }
    } catch {
      setError('Could not reach SellerDesk. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen contentContainerStyle={{ width: '100%', maxWidth: 480, alignSelf: 'center' }}>
      <Text variant="title">{copy[mode].title}</Text>
      {invalidLink ? (
        <Text accessibilityRole="alert">
          This reset link is invalid or expired. Request a new link from the sign-in screen.
        </Text>
      ) : done ? (
        <Text>{copy[mode].success}</Text>
      ) : (
        <>
          <FormField
            label={label}
            error={error}
            hint={resetting ? passwordRequirements : undefined}
          >
            <TextInput
              accessibilityLabel={label}
              autoCapitalize="none"
              autoComplete={resetting ? 'new-password' : 'email'}
              autoCorrect={false}
              inputMode={resetting ? 'text' : 'email'}
              invalid={Boolean(error)}
              onChangeText={setValue}
              secureTextEntry={resetting}
              value={value}
            />
          </FormField>
          <Button label={copy[mode].action} loading={busy} onPress={handleSubmit} />
        </>
      )}
      <Button label="Back to sign in" variant="secondary" disabled={busy} onPress={onBack} />
    </Screen>
  );
}
