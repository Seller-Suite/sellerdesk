import {
  AUTH_ERROR_CODES,
  LOCKOUT_SECONDS,
  OTP_LENGTH,
  RESEND_COOLDOWN_SECONDS,
} from '@repo/contracts';
import { useCallback, useRef, useState } from 'react';

import type { AuthActionError, AuthActionResult, PasteFromClipboard } from '../types';
import { describeAuthError, sanitizeCodeDigits } from '../utils';

import { useCountdown, type Countdown } from './useCountdown';

/** Visual state of the code form: the default entry state, a wrong code, or an expired code. */
export type CodeEntryStatus = 'default' | 'incorrect' | 'expired';

/** Lockout after too many wrong codes; the key changes on every lockout so its countdown starts fresh. */
export type CodeLockout = { key: number; retryAfterSeconds: number };

/** Dependencies for a six-digit code flow: the verify and resend actions, the success callback, and an optional clipboard reader. */
export type CodeVerificationOptions = {
  verifyCode: (code: string) => Promise<AuthActionResult>;
  resendCode: () => Promise<AuthActionResult>;
  onVerified: (code: string) => void;
  readClipboard?: PasteFromClipboard;
};

/** Everything a code-entry screen renders and calls: the code, status, notices, lockout and countdown. */
export type CodeVerification = {
  code: string;
  status: CodeEntryStatus;
  notice: string | undefined;
  lockout: CodeLockout | undefined;
  countdown: Countdown;
  isVerifying: boolean;
  isResending: boolean;
  canSubmit: boolean;
  changeCode: (nextCode: string) => void;
  submitCode: () => Promise<void>;
  resendCode: () => Promise<void>;
  endLockout: () => void;
  pasteCode: () => Promise<void>;
};

/** Owns the code-entry state machine: verifying, resending, wrong or expired codes, throttling and the resend countdown. */
export function useCodeVerification({
  verifyCode,
  resendCode,
  onVerified,
  readClipboard,
}: CodeVerificationOptions): CodeVerification {
  const [code, setCode] = useState('');
  const [status, setStatus] = useState<CodeEntryStatus>('default');
  const [notice, setNotice] = useState<string>();
  const [lockout, setLockout] = useState<CodeLockout>();
  const [pendingAction, setPendingAction] = useState<'verify' | 'resend'>();
  const lockoutSequence = useRef(0);
  // Set the instant a request starts, because state updates land a render later and a second press can arrive first.
  const isRequestInFlight = useRef(false);
  const countdown = useCountdown(RESEND_COOLDOWN_SECONDS);
  const { isRunning: isCountdownRunning, restart: restartCountdown } = countdown;
  const canSubmit = code.length === OTP_LENGTH && pendingAction === undefined;

  // Starts a lockout countdown from the server's retry window, falling back to the default lockout length.
  const startLockout = useCallback((retryAfterSeconds: number | undefined) => {
    lockoutSequence.current += 1;
    setLockout({
      key: lockoutSequence.current,
      retryAfterSeconds: retryAfterSeconds ?? LOCKOUT_SECONDS,
    });
  }, []);

  // Records the outcome of a rejected verify request: wrong and expired codes change the status, throttling locks the form.
  const applyVerifyError = useCallback(
    (error: AuthActionError) => {
      switch (error.code) {
        case AUTH_ERROR_CODES.INVALID_CODE:
          setStatus('incorrect');
          return;
        case AUTH_ERROR_CODES.CODE_EXPIRED:
          setStatus('expired');
          return;
        case AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS:
          startLockout(error.retryAfterSeconds);
          return;
        default:
          setNotice(describeAuthError(error));
      }
    },
    [startLockout]
  );

  // Records a rejected resend request, keeping the countdown in step with the server's cooldown.
  const applyResendError = useCallback(
    (error: AuthActionError) => {
      switch (error.code) {
        case AUTH_ERROR_CODES.RESEND_TOO_SOON:
          restartCountdown(error.retryAfterSeconds ?? RESEND_COOLDOWN_SECONDS);
          setNotice(describeAuthError(error));
          return;
        case AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS:
          startLockout(error.retryAfterSeconds);
          return;
        default:
          setNotice(describeAuthError(error));
      }
    },
    [restartCountdown, startLockout]
  );

  // Submits a complete code once, even if Enter and a tap land together; a wrong code keeps the digits so the person can correct them.
  const submitCode = useCallback(async () => {
    if (!canSubmit || isRequestInFlight.current) return;
    isRequestInFlight.current = true;
    setPendingAction('verify');
    setNotice(undefined);
    try {
      const result = await verifyCode(code);
      if (result.ok) {
        onVerified(code);
      } else {
        applyVerifyError(result.error);
      }
    } finally {
      isRequestInFlight.current = false;
      setPendingAction(undefined);
    }
  }, [applyVerifyError, canSubmit, code, onVerified, verifyCode]);

  // Requests a new code when the cooldown has ended and no other request is running; success clears the old digits and restarts the cooldown.
  const requestNewCode = useCallback(async () => {
    if (pendingAction !== undefined || isCountdownRunning || isRequestInFlight.current) return;
    isRequestInFlight.current = true;
    setPendingAction('resend');
    setNotice(undefined);
    try {
      const result = await resendCode();
      if (result.ok) {
        setCode('');
        setStatus('default');
        restartCountdown(RESEND_COOLDOWN_SECONDS);
      } else {
        applyResendError(result.error);
      }
    } finally {
      isRequestInFlight.current = false;
      setPendingAction(undefined);
    }
  }, [applyResendError, isCountdownRunning, pendingAction, resendCode, restartCountdown]);

  // Stores the typed digits and clears a wrong-code state so the next submit is judged afresh.
  const changeCode = useCallback((nextCode: string) => {
    setCode(nextCode);
    setStatus((currentStatus) => (currentStatus === 'incorrect' ? 'default' : currentStatus));
  }, []);

  // Ends the lockout and returns to an empty code form.
  const endLockout = useCallback(() => {
    setLockout(undefined);
    setCode('');
    setStatus('default');
  }, []);

  // Fills the code from the clipboard when a reader is available and it contains text.
  const pasteCode = useCallback(async () => {
    if (!readClipboard) return;
    const clipboardText = await readClipboard();
    if (clipboardText) changeCode(sanitizeCodeDigits(clipboardText));
  }, [changeCode, readClipboard]);

  return {
    code,
    status,
    notice,
    lockout,
    countdown,
    isVerifying: pendingAction === 'verify',
    isResending: pendingAction === 'resend',
    canSubmit,
    changeCode,
    submitCode,
    resendCode: requestNewCode,
    endLockout,
    pasteCode,
  };
}
