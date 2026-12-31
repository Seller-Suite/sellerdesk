import {
  AUTH_ERROR_CODES,
  LOCKOUT_SECONDS,
  OTP_LENGTH,
  RESEND_COOLDOWN_SECONDS,
} from '@repo/contracts';
import { useLayoutEffect, useRef, useState } from 'react';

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
  /** The owning challenge is still current; absent for standalone code-entry consumers. */
  isCurrent?: () => boolean;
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

/** Owns one code challenge: every request and completion is bound to this mount, its current digits and its live owner. */
export function useCodeVerification({
  verifyCode,
  resendCode,
  onVerified,
  readClipboard,
  isCurrent,
}: CodeVerificationOptions): CodeVerification {
  const [code, setCode] = useState('');
  const [status, setStatus] = useState<CodeEntryStatus>('default');
  const [notice, setNotice] = useState<string>();
  const [lockout, setLockout] = useState<CodeLockout>();
  const [pendingAction, setPendingAction] = useState<'verify' | 'resend'>();
  const [revision, setRevision] = useState(0);
  const [completed, setCompleted] = useState(false);
  const live = useRef(false);
  const [initialCooldownUntil] = useState(() => Date.now() + RESEND_COOLDOWN_SECONDS * 1000);
  const owner = useRef({
    code: '',
    status: 'default' as CodeEntryStatus,
    revision: 0,
    busy: false,
    completed: false,
    lockoutSequence: 0,
    lockedUntil: 0,
    cooldownUntil: initialCooldownUntil,
  });
  useLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const countdown = useCountdown(RESEND_COOLDOWN_SECONDS);
  const currentActions = useRef({ verifyCode, resendCode });
  useLayoutEffect(() => {
    currentActions.current = { verifyCode, resendCode };
  });
  const renderRegistration = useRef<object | undefined>(undefined);
  const renderToken = {};
  useLayoutEffect(() => {
    renderRegistration.current = renderToken;
    return () => {
      renderRegistration.current = undefined;
    };
  });

  /** Checks this exact mounted challenge, including the screen's synchronous opening guard. */
  const isLive = () => live.current && (isCurrent?.() ?? true);
  /** A handler created before a newer edit or settled request must not act for that newer challenge. */
  const isLatest = () =>
    isLive() && revision === owner.current.revision && !owner.current.completed;
  /** Invalidates retained controls before a new render is available. */
  const advance = () => {
    owner.current.revision += 1;
    setRevision(owner.current.revision);
  };
  /** Writes the current code and visual status together, before any asynchronous action can observe them. */
  const updateCode = (nextCode: string, nextStatus: CodeEntryStatus) => {
    owner.current.code = nextCode;
    owner.current.status = nextStatus;
    setCode(nextCode);
    setStatus(nextStatus);
  };
  /** Restarts the real deadline as well as the displayed countdown, so retained resend callbacks cannot bypass it. */
  const restartCooldown = (seconds = RESEND_COOLDOWN_SECONDS) => {
    owner.current.cooldownUntil = Date.now() + seconds * 1000;
    countdown.restart(seconds);
  };
  /** Records a server lockout; leaving the view is allowed, but retry cannot shorten this deadline. */
  const startLockout = (retryAfterSeconds: number | undefined) => {
    const seconds = retryAfterSeconds ?? LOCKOUT_SECONDS;
    owner.current.lockoutSequence += 1;
    owner.current.lockedUntil = Date.now() + seconds * 1000;
    setLockout({ key: owner.current.lockoutSequence, retryAfterSeconds: seconds });
  };
  /** Applies a current verification failure without inventing a successful sign-in. */
  const applyVerifyError = (error: AuthActionError) => {
    switch (error.code) {
      case AUTH_ERROR_CODES.INVALID_CODE:
        updateCode(owner.current.code, 'incorrect');
        break;
      case AUTH_ERROR_CODES.CODE_EXPIRED:
        updateCode(owner.current.code, 'expired');
        break;
      case AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS:
        startLockout(error.retryAfterSeconds);
        break;
      default:
        setNotice(describeAuthError(error));
    }
  };
  /** A resend with an uncertain transport outcome may have delivered; wait before another explicit request. */
  const applyResendError = (error: AuthActionError) => {
    switch (error.code) {
      case AUTH_ERROR_CODES.RESEND_TOO_SOON:
        restartCooldown(error.retryAfterSeconds ?? RESEND_COOLDOWN_SECONDS);
        break;
      case AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS:
        startLockout(error.retryAfterSeconds);
        return;
      case AUTH_ERROR_CODES.NETWORK_ERROR:
      case AUTH_ERROR_CODES.UNKNOWN:
        restartCooldown();
        break;
    }
    setNotice(describeAuthError(error));
  };
  /** Begins one request synchronously and retires its controls before publishing pending state. */
  const begin = (action: 'verify' | 'resend') => {
    if (!isLatest() || owner.current.busy || lockout) return undefined;
    owner.current.busy = true;
    const requestRevision = owner.current.revision + 1;
    advance();
    setPendingAction(action);
    setNotice(undefined);
    return requestRevision;
  };
  /** Releases only live work; a retired completion must not update another opening or navigate. */
  const finish = (requestRevision: number) => {
    if (owner.current.revision !== requestRevision) return;
    owner.current.busy = false;
    if (live.current) {
      advance();
      setPendingAction(undefined);
    }
  };
  /** A thrown transport failure is uncertain, never evidence of delivery or authentication. */
  const unknownFailure: AuthActionResult = {
    ok: false,
    error: { code: AUTH_ERROR_CODES.NETWORK_ERROR, message: '' },
  };
  /** Verifies the currently entered digits exactly once; only a live accepted answer calls the owner. */
  const submitCode = async () => {
    const submitted = owner.current.code;
    if (submitted.length !== OTP_LENGTH || owner.current.status === 'expired') return;
    const requestRevision = begin('verify');
    if (requestRevision === undefined) return;
    try {
      if (
        !isLive() ||
        owner.current.revision !== requestRevision ||
        currentActions.current.verifyCode !== verifyCode
      )
        return;
      let result: AuthActionResult;
      try {
        result = await verifyCode(submitted);
      } catch {
        result = unknownFailure;
      }
      if (!isLive()) return;
      if (result.ok) {
        owner.current.completed = true;
        setCompleted(true);
        setPendingAction(undefined);
        onVerified(submitted);
      } else applyVerifyError(result.error);
    } finally {
      finish(requestRevision);
    }
  };
  /** Requests a new code only at the actual cooldown deadline and from the live opening. */
  const requestNewCode = async () => {
    if (Date.now() < owner.current.cooldownUntil) return;
    const requestRevision = begin('resend');
    if (requestRevision === undefined) return;
    try {
      if (
        !isLive() ||
        owner.current.revision !== requestRevision ||
        currentActions.current.resendCode !== resendCode
      )
        return;
      let result: AuthActionResult;
      try {
        result = await resendCode();
      } catch {
        result = unknownFailure;
      }
      if (!isLive()) return;
      if (result.ok) {
        updateCode('', 'default');
        restartCooldown();
      } else applyResendError(result.error);
    } finally {
      finish(requestRevision);
    }
  };
  /** Accepts only an edit from the current challenge; old callbacks cannot overwrite newer digits. */
  const changeCode = (nextCode: string) => {
    if (
      !isLive() ||
      renderRegistration.current !== renderToken ||
      owner.current.busy ||
      owner.current.completed ||
      lockout
    )
      return;
    const sanitized = sanitizeCodeDigits(nextCode);
    updateCode(sanitized, owner.current.status === 'incorrect' ? 'default' : owner.current.status);
    advance();
  };
  /** Ends the server lockout only when its actual retry window has elapsed. */
  const endLockout = () => {
    if (!isLatest() || !lockout || Date.now() < owner.current.lockedUntil) return;
    setLockout(undefined);
    updateCode('', 'default');
    advance();
  };
  /** A clipboard answer is accepted only if no newer edit, request, or retirement happened while awaiting it. */
  const pasteCode = async () => {
    if (!readClipboard || !isLatest() || owner.current.busy || lockout) return;
    try {
      const clipboardText = await readClipboard();
      if (clipboardText && isLatest()) {
        updateCode(
          sanitizeCodeDigits(clipboardText),
          owner.current.status === 'incorrect' ? 'default' : owner.current.status
        );
        advance();
      }
    } catch {
      /* Clipboard access is optional; never submit or invent digits. */
    }
  };

  return {
    code,
    status,
    notice,
    lockout,
    countdown,
    isVerifying: pendingAction === 'verify',
    isResending: pendingAction === 'resend',
    canSubmit:
      code.length === OTP_LENGTH &&
      status !== 'expired' &&
      !lockout &&
      !completed &&
      pendingAction === undefined,
    changeCode,
    submitCode,
    resendCode: requestNewCode,
    endLockout,
    pasteCode,
  };
}
