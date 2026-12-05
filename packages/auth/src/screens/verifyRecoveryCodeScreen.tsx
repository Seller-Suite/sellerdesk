import { Text } from '@repo/ui';

import { CodeEntryPanel, type CodeEntryCopy } from '../components/codeEntryPanel';
import { AuthLayout } from '../components/authLayout';
import { TooManyAttemptsView } from '../components/tooManyAttemptsView';
import { useCodeVerification } from '../hooks/useCodeVerification';
import type { VerifyRecoveryCodeScreenProps } from '../types';

import { AUTH_SCREEN_CONTENT, VERIFY_RECOVERY_COPY } from './constants';
import { resolveCodeEntryContentKey } from './utils';

// Password recovery code entry: the same code states as email verification.
export function VerifyRecoveryCodeScreen({
  email,
  onBack,
  onPasteFromClipboard,
  onResend,
  onSignIn,
  onVerified,
  onVerifyCode,
}: VerifyRecoveryCodeScreenProps) {
  const verification = useCodeVerification({
    verifyCode: onVerifyCode,
    resendCode: onResend,
    onVerified,
    readClipboard: onPasteFromClipboard,
  });
  const content =
    AUTH_SCREEN_CONTENT[resolveCodeEntryContentKey(verification, 'verifyRecoveryCode')];
  const copy: CodeEntryCopy = {
    backLabel: VERIFY_RECOVERY_COPY.backLabel,
    heading: VERIFY_RECOVERY_COPY.heading,
    submitLabel: VERIFY_RECOVERY_COPY.submitLabel,
    description: (
      <Text className="text-muted-foreground" variant="body">
        {`${VERIFY_RECOVERY_COPY.descriptionPrefix} ${email}, ${VERIFY_RECOVERY_COPY.descriptionSuffix}`}
      </Text>
    ),
  };

  return (
    <AuthLayout geometry="copyPanel" intro={content.intro}>
      {verification.lockout ? (
        <TooManyAttemptsView
          key={verification.lockout.key}
          onBackToSignIn={onSignIn ?? onBack}
          onBackToSignUp={onBack}
          topLinkLabel={VERIFY_RECOVERY_COPY.backLabel}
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
