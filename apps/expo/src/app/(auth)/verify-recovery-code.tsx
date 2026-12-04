import { VerifyRecoveryCodeScreen } from '@repo/auth';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';

import { pasteFromClipboard } from '@/auth/clipboard';
import { AUTH_ROUTES } from '@/auth/constants';
import { useAuthActions } from '@/auth/hooks/useAuthActions';
import { setPendingRecovery } from '@/auth/recoveryCodeStore';
import { navigateBackOr, readEmailParam } from '@/auth/utils';

// Verify-recovery-code route: checks the code and keeps it in memory for the reset step, never in the URL.
export default function VerifyRecoveryCodeRoute() {
  const router = useRouter();
  const actions = useAuthActions();
  const { email: emailParam } = useLocalSearchParams<{ email?: string }>();
  const email = readEmailParam(emailParam);

  if (!email) return <Redirect href={AUTH_ROUTES.FORGOT_PASSWORD} />;

  return (
    <VerifyRecoveryCodeScreen
      email={email}
      onVerifyCode={(code) => actions.checkRecoveryCode({ email, code })}
      onResend={() => actions.requestRecoveryCode(email)}
      onBack={() => navigateBackOr(router, AUTH_ROUTES.FORGOT_PASSWORD)}
      onSignIn={() => router.replace(AUTH_ROUTES.SIGN_IN)}
      onVerified={(code) => {
        setPendingRecovery(email, code);
        router.push(AUTH_ROUTES.RESET_PASSWORD);
      }}
      onPasteFromClipboard={pasteFromClipboard}
    />
  );
}
