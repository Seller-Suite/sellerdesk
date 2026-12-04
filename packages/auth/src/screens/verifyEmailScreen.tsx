import { Text } from '@repo/ui';
import { View } from 'react-native';

import { CodeEntryPanel, type CodeEntryCopy } from '../components/codeEntryPanel';
import { AuthLayout } from '../components/authLayout';
import { TooManyAttemptsView } from '../components/tooManyAttemptsView';
import { useCodeVerification } from '../hooks/useCodeVerification';
import type { VerifyEmailScreenProps } from '../types';

import { AUTH_SCREEN_CONTENT, VERIFY_EMAIL_COPY } from './constants';
import { resolveVerifyEmailContentKey } from './utils';

// Email verification: enter the six-digit code, resend it after the cooldown, and handle wrong, expired and throttled codes.
export function VerifyEmailScreen({
  email,
  onBack,
  onPasteFromClipboard,
  onResend,
  onSignIn,
  onVerified,
  onVerify,
}: VerifyEmailScreenProps) {
  const verification = useCodeVerification({
    verifyCode: onVerify,
    resendCode: onResend,
    onVerified,
    readClipboard: onPasteFromClipboard,
  });
  const content = AUTH_SCREEN_CONTENT[resolveVerifyEmailContentKey(verification)];
  // The description is the prefix line over the email line, with no gap between them, as in the Figma frames.
  const copy: CodeEntryCopy = {
    backLabel: VERIFY_EMAIL_COPY.backLabel,
    heading: VERIFY_EMAIL_COPY.heading,
    submitLabel: VERIFY_EMAIL_COPY.submitLabel,
    description: (
      <View>
        <Text className="text-muted" variant="body">
          {VERIFY_EMAIL_COPY.descriptionPrefix}
        </Text>
        <Text className="text-muted" variant="body">
          {email}
        </Text>
      </View>
    ),
  };

  return (
    <AuthLayout geometry="copyPanel" intro={content.intro}>
      {verification.lockout ? (
        <TooManyAttemptsView
          key={verification.lockout.key}
          onBackToSignIn={onSignIn ?? onBack}
          onBackToSignUp={onBack}
          onRetry={verification.endLockout}
          retryAfterSeconds={verification.lockout.retryAfterSeconds}
        />
      ) : (
        <CodeEntryPanel
          copy={copy}
          onBack={onBack}
          onPasteFromClipboard={onPasteFromClipboard ? verification.pasteCode : undefined}
          verification={verification}
        />
      )}
    </AuthLayout>
  );
}
