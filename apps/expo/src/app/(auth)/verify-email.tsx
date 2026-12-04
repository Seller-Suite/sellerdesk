import { VerifyEmailScreen } from '@repo/auth';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';

import { pasteFromClipboard } from '@/auth/clipboard';
import { AUTH_ROUTES, REQUEST_CODE_PARAM_VALUE } from '@/auth/constants';
import { useVerifyEmailFlow } from '@/auth/hooks/useVerifyEmailFlow';
import type { VerifyEmailOrigin } from '@/auth/types';
import { readEmailParam, readVerifyEmailOrigin, resolveVerifyEmailBackTarget } from '@/auth/utils';

// Verify-email route: validates the email and origin parameters, then hands the verification flow to the screen.
export default function VerifyEmailRoute() {
  const params = useLocalSearchParams<{ email?: string; requestCode?: string; from?: string }>();
  const email = readEmailParam(params.email);

  if (!email) return <Redirect href={AUTH_ROUTES.SIGN_IN} />;

  return (
    <VerifyEmailStep
      email={email}
      origin={readVerifyEmailOrigin(params.from)}
      requestCodeOnArrival={params.requestCode === REQUEST_CODE_PARAM_VALUE}
    />
  );
}

// Connects the verify-email screen to the verification flow; Back replaces to the screen named by the origin, so it never depends on stack history.
function VerifyEmailStep({
  email,
  origin,
  requestCodeOnArrival,
}: {
  email: string;
  origin: VerifyEmailOrigin;
  requestCodeOnArrival: boolean;
}) {
  const router = useRouter();
  const flow = useVerifyEmailFlow(email, requestCodeOnArrival);
  const backTarget = resolveVerifyEmailBackTarget(origin);

  return (
    <VerifyEmailScreen
      backLabel={backTarget.label}
      email={email}
      onVerify={flow.verify}
      onResend={flow.resend}
      onBack={() => router.replace(backTarget.href)}
      onSignIn={() => router.replace(AUTH_ROUTES.SIGN_IN)}
      onVerified={() => router.replace(AUTH_ROUTES.WORKSPACE_HOME)}
      onPasteFromClipboard={pasteFromClipboard}
      sendArrivalCode={flow.sendArrivalCode}
    />
  );
}
