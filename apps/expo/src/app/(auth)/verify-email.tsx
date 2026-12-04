import { VerifyEmailScreen } from '@repo/auth';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';

import { pasteFromClipboard } from '@/auth/clipboard';
import { AUTH_ROUTES, REQUEST_CODE_PARAM_VALUE } from '@/auth/constants';
import { useVerifyEmailFlow } from '@/auth/hooks/useVerifyEmailFlow';
import { navigateBackOr, readEmailParam } from '@/auth/utils';

// Verify-email route: validates the email parameter, then hands the verification flow to the screen.
export default function VerifyEmailRoute() {
  const params = useLocalSearchParams<{ email?: string; requestCode?: string }>();
  const email = readEmailParam(params.email);

  if (!email) return <Redirect href={AUTH_ROUTES.SIGN_IN} />;

  return (
    <VerifyEmailStep
      email={email}
      requestCodeOnArrival={params.requestCode === REQUEST_CODE_PARAM_VALUE}
    />
  );
}

// Connects the verify-email screen to the verification flow once a valid email is known.
function VerifyEmailStep({
  email,
  requestCodeOnArrival,
}: {
  email: string;
  requestCodeOnArrival: boolean;
}) {
  const router = useRouter();
  const flow = useVerifyEmailFlow(email, requestCodeOnArrival);

  return (
    <VerifyEmailScreen
      email={email}
      onVerify={flow.verify}
      onResend={flow.resend}
      onBack={() => navigateBackOr(router, AUTH_ROUTES.SIGN_UP)}
      onSignIn={() => router.replace(AUTH_ROUTES.SIGN_IN)}
      onVerified={() => router.replace(AUTH_ROUTES.ACCOUNT_READY)}
      onPasteFromClipboard={pasteFromClipboard}
    />
  );
}
