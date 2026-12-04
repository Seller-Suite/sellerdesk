import { useRouter } from 'expo-router';
import { useCallback, useEffect, useRef } from 'react';

import { holdAccountReady, releaseAccountReadyHold } from '../accountReadyHold';

import { useAuthActions } from './useAuthActions';

/** Verification handlers for the verify-email screen; the account-ready hold covers the check so the guard cannot redirect early. */
export function useVerifyEmailFlow(email: string, requestCodeOnArrival: boolean) {
  const actions = useAuthActions();
  const router = useRouter();
  const hasRequestedOnArrivalRef = useRef(false);

  useEffect(() => {
    // Sends one fresh code after sign-in found the account unverified, then clears the flag so a reload does not resend it.
    if (!requestCodeOnArrival || hasRequestedOnArrivalRef.current) return;

    hasRequestedOnArrivalRef.current = true;
    void actions.sendVerificationCode(email);
    router.setParams({ requestCode: '' });
  }, [actions, email, requestCodeOnArrival, router]);

  // Holds the account-ready step before the request, because the session refresh can run before the caller resumes.
  const verify = useCallback(
    async (code: string) => {
      holdAccountReady();
      const result = await actions.verifyEmailCode({ email, code });
      if (!result.ok) releaseAccountReadyHold();

      return result;
    },
    [actions, email]
  );

  const resend = useCallback(() => actions.sendVerificationCode(email), [actions, email]);

  return { verify, resend };
}
