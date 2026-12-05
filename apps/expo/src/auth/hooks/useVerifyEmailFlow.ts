import { useRouter } from 'expo-router';
import { useCallback, useEffect, useRef } from 'react';

import { useAuthActions } from './useAuthActions';

/** Verification handlers for the verify-email screen, plus the arrival send that the screen runs when sign-in asked for a fresh code. */
export function useVerifyEmailFlow(email: string, requestCodeOnArrival: boolean) {
  const actions = useAuthActions();
  const router = useRouter();
  const hasClearedArrivalFlagRef = useRef(false);

  useEffect(() => {
    // Clears the arrival flag once so a reload does not ask for another code; the verification hook sends the code the flag asked for.
    if (!requestCodeOnArrival || hasClearedArrivalFlagRef.current) return;

    hasClearedArrivalFlagRef.current = true;
    router.setParams({ requestCode: '' });
  }, [requestCodeOnArrival, router]);

  // Checks the code with the API; the caller decides where a verified user goes next.
  const verify = useCallback(
    (code: string) => actions.verifyEmailCode({ email, code }),
    [actions, email]
  );

  // Requests a fresh code for the address; used for resends and for the arrival send.
  const sendCode = useCallback(() => actions.sendVerificationCode(email), [actions, email]);

  // The arrival send is offered only while the screen was opened asking for a code, so it is undefined once the flag is cleared.
  return {
    verify,
    resend: sendCode,
    sendArrivalCode: requestCodeOnArrival ? sendCode : undefined,
  };
}
