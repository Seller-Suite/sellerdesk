import { emailAddressSchema, OTP_LENGTH, verificationCodeSchema } from '@repo/contracts';
import { Button, FormField, Screen, Text, TextInput } from '@repo/ui';
import { useRef, useState } from 'react';

import { runAuthRequest } from '@/auth/authActions';
import { authClient } from '@/lib/authClient';

/** Lets a signed-in seller verify their current address or replace an unverified address. */
export function AccountSettingsScreen() {
  const { data } = authClient.useSession();
  const user = data?.user;
  const [address, setAddress] = useState<string>();
  const [recipient, setRecipient] = useState<string>();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string>();
  const [isBusy, setIsBusy] = useState(false);
  const [isVerified, setIsVerified] = useState(false);
  const pending = useRef(false);
  const currentEmail = user?.email;
  const shownEmail = isVerified ? recipient : currentEmail;

  /** Sends or resends a code to the validated address and keeps it fixed during code entry. */
  async function sendCode() {
    if (pending.current) return;
    const parsed = emailAddressSchema.safeParse(recipient ?? address ?? currentEmail);
    if (!parsed.success) {
      setError('Enter a valid email address.');
      return;
    }

    const email = parsed.data;
    pending.current = true;
    setIsBusy(true);
    setError(undefined);
    try {
      const result = await runAuthRequest(() =>
        email === currentEmail
          ? authClient.emailOtp.sendVerificationOtp({ email })
          : authClient.emailOtp.requestEmailChange({ email })
      );
      if (result.ok) {
        setRecipient(email);
        setCode('');
      } else {
        setError(result.error.message);
      }
    } finally {
      pending.current = false;
      setIsBusy(false);
    }
  }

  /** Verifies the code for the address shown on screen. */
  async function verifyCode() {
    if (!recipient || pending.current) return;
    const parsed = verificationCodeSchema.safeParse(code);
    if (!parsed.success) {
      setError(`Enter the ${OTP_LENGTH}-digit code.`);
      return;
    }

    const input = { email: recipient, code: parsed.data };
    pending.current = true;
    setIsBusy(true);
    setError(undefined);
    try {
      const result = await runAuthRequest(() =>
        recipient === currentEmail
          ? authClient.emailOtp.verifyEmail(input)
          : authClient.emailOtp.confirmEmailChange(input)
      );
      if (result.ok) setIsVerified(true);
      else setError(result.error.message);
    } finally {
      pending.current = false;
      setIsBusy(false);
    }
  }

  /** Returns to address entry without carrying over the previous code or error. */
  function editAddress() {
    setAddress(recipient);
    setRecipient(undefined);
    setCode('');
    setError(undefined);
  }

  const emailVerified = isVerified || user?.emailVerified;
  return (
    <Screen className="mx-auto w-full max-w-lg">
      <Text variant="title">Email address</Text>
      {emailVerified ? (
        <Text selectable>{shownEmail} · Verified</Text>
      ) : recipient ? (
        <>
          <FormField label="Verification code" hint={`Enter the code sent to ${recipient}.`}>
            <TextInput
              value={code}
              onChangeText={setCode}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={OTP_LENGTH}
              editable={!isBusy}
            />
          </FormField>
          <Button label="Verify email" loading={isBusy} onPress={verifyCode} />
          <Button label="Resend code" disabled={isBusy} variant="secondary" onPress={sendCode} />
          <Button
            label="Edit email address"
            disabled={isBusy}
            variant="secondary"
            onPress={editAddress}
          />
        </>
      ) : (
        <>
          <FormField label="Email address">
            <TextInput
              value={address ?? currentEmail ?? ''}
              onChangeText={setAddress}
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              editable={!isBusy}
            />
          </FormField>
          <Button label="Send verification code" loading={isBusy} onPress={sendCode} />
        </>
      )}
      {error ? <Text accessibilityRole="alert">{error}</Text> : null}
    </Screen>
  );
}
