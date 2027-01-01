import {
  emailAddressSchema,
  isUndeliverableEmail,
  OTP_LENGTH,
  verificationCodeSchema,
} from '@repo/contracts';
import { Button, FormField, LoadingScreen, Screen, Text, TextInput } from '@repo/ui';
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import type { TextInput as NativeTextInput } from 'react-native';

import { runAuthRequest } from '@/auth/authActions';
import { useRootSessionDispatch } from '@/auth/rootSessionDispatch';
import type { RootSessionProof } from '@/auth/rootSessionAuthority';
import { authClient } from '@/lib/authClient';
import { SESSION_CONFIRMATION_TIMEOUT_MS } from '@/lib/constants';

import { ACCOUNT_EMAIL_STRINGS, FLOW_PHASE, RECONCILING_PHASES } from './constants';
import { useAccountEmailProof, type AccountEmailProof } from './sessionProof';
import type { FlowError, FlowPhase, FocusTarget, ResendLock } from './types';
import {
  clearVerificationUnresolved,
  isVerificationUnresolved,
  markVerificationUnresolved,
  settleVerificationFromSession,
} from './unresolvedVerifications';
import {
  announceOnIos,
  buildFlowScopeKey,
  focusInput,
  isDefinitiveRejection,
  normalizeEmail,
  resolveSessionIdentity,
} from './utils';
import type { SessionIdentity } from './utils';

type EmailVerificationFlowProps = {
  identity: SessionIdentity;
  isSettled: boolean;
  hasSessionError: boolean;
  refetchSession: () => Promise<unknown>;
  dispatchProof: RootSessionProof | undefined;
  emailProof: AccountEmailProof;
  isDispatchCurrent: () => boolean;
};

/** The screen heading; the field label below it is a different string so the two are never announced as the same thing. */
function EmailHeading() {
  return (
    <Text accessibilityRole="header" variant="title">
      {ACCOUNT_EMAIL_STRINGS.title}
    </Text>
  );
}

/** Binds the email flow to one coherent, settled session; anything else fails closed before the flow renders or dispatches. */
export function AccountSettingsScreen() {
  const session = authClient.useSession();
  const root = useRootSessionDispatch();
  const dispatchProof = root?.proof;
  const identity = resolveSessionIdentity(session.data);
  const emailAuthority = useAccountEmailProof(identity);
  const sdkSettled =
    !session.isPending && !session.isRefetching && !session.error && emailAuthority.matches;
  const isDispatchCurrent = () =>
    Boolean(
      emailAuthority.isCurrent() &&
      dispatchProof?.authority.kind === 'signed-in' &&
      dispatchProof.authority.userId === identity?.userId &&
      dispatchProof.authority.sessionId === identity?.sessionId &&
      root?.isCurrent(dispatchProof) === true
    );
  // An independently settled SDK email snapshot is not permission to display account data.
  const isSettled = sdkSettled && isDispatchCurrent();
  const [, recheckRootCommit] = useReducer((value: number) => value + 1, 0);
  useLayoutEffect(() => {
    if (!sdkSettled || isSettled || !dispatchProof || !root) return;
    let active = true;
    // The actual parent registers a replacement proof during its layout commit, after this
    // child's render. Recheck only this exact captured identity; never infer or retry a session.
    void Promise.resolve().then(() => {
      if (active && isDispatchCurrent()) recheckRootCommit();
    });
    return () => {
      active = false;
    };
  });

  if (!identity) {
    if (session.isPending && !session.data) return <LoadingScreen />;
    const isUnavailable = Boolean(session.error || session.data);
    return (
      <Screen className="mx-auto w-full max-w-lg">
        <EmailHeading />
        <Text accessibilityRole={isUnavailable ? 'alert' : undefined}>
          {isUnavailable
            ? ACCOUNT_EMAIL_STRINGS.sessionUnavailable
            : ACCOUNT_EMAIL_STRINGS.signedOut}
        </Text>
      </Screen>
    );
  }

  // A new user, session id or address remounts the flow, which drops its drafts and retires its pending requests.
  return (
    <EmailVerificationFlow
      key={buildFlowScopeKey(identity)}
      identity={identity}
      isSettled={isSettled}
      hasSessionError={Boolean(session.error)}
      refetchSession={session.refetch}
      dispatchProof={dispatchProof}
      emailProof={emailAuthority.proof}
      isDispatchCurrent={isDispatchCurrent}
    />
  );
}

/** Lets a signed-in seller verify their current address or replace an unverified address. */
function EmailVerificationFlow({
  identity,
  isSettled,
  hasSessionError,
  refetchSession,
  dispatchProof,
  emailProof,
  isDispatchCurrent,
}: EmailVerificationFlowProps) {
  const { userId, sessionId, email: currentEmail, isEmailVerified } = identity;
  const sessionEmail = normalizeEmail(currentEmail);
  const initialAddress = isUndeliverableEmail(currentEmail) ? '' : currentEmail;
  const [address, setAddress] = useState<string>();
  const [recipient, setRecipient] = useState<string>();
  const [code, setCode] = useState('');
  const [error, setError] = useState<FlowError>();
  // A verify left unresolved for this exact session and address by an earlier flow keeps this one blocked from the start.
  const [startingPhase] = useState<FlowPhase>(() =>
    isVerificationUnresolved(identity) ? FLOW_PHASE.UNCONFIRMED : FLOW_PHASE.IDLE
  );
  const [phase, setPhase] = useState<FlowPhase>(startingPhase);
  const [resendLock, setResendLock] = useState<ResendLock>();
  const generation = useRef(0);
  const priorDispatchProof = useRef(dispatchProof);
  const priorEmailProof = useRef(emailProof);
  const committedRefresh = useRef<
    { isCurrent: () => boolean; refetch: () => Promise<unknown> } | undefined
  >(undefined);
  const addressInputRef = useRef<NativeTextInput>(null);
  const codeInputRef = useRef<NativeTextInput>(null);
  const pendingFocus = useRef<FocusTarget | undefined>(undefined);
  const wasVerified = useRef(isEmailVerified);
  const phaseRef = useRef<FlowPhase>(startingPhase);
  const registration = useRef<object | undefined>(undefined);
  const nextLockId = useRef(0);
  const renderToken = {};
  const isBusy = phase === FLOW_PHASE.SENDING || phase === FLOW_PHASE.VERIFYING;
  const isReconciling = RECONCILING_PHASES.includes(phase);
  const targetParsed = emailAddressSchema.safeParse(recipient ?? address ?? initialAddress);
  const isResendLocked = targetParsed.success && resendLock?.email === targetParsed.data;

  // Only the latest committed render is live; a callback retained from an older render or after unmount is refused.
  useLayoutEffect(() => {
    registration.current = renderToken;
    committedRefresh.current = { isCurrent: isDispatchCurrent, refetch: refetchSession };
    return () => {
      registration.current = undefined;
      committedRefresh.current = undefined;
    };
  });

  // Unmounting retires every request still in flight so its late result cannot touch this screen or the client.
  useLayoutEffect(
    () => () => {
      generation.current += 1;
    },
    []
  );

  // Only a settled, coherent session can prove the outcome of an earlier verify, so the record is ended there and nowhere else.
  useLayoutEffect(() => {
    if (isSettled && isDispatchCurrent()) {
      settleVerificationFromSession({ userId, sessionId, email: currentEmail, isEmailVerified });
    }
  });

  // Moves focus once, after the render that mounted or re-enabled the requested input; a target that is not on screen is dropped, never carried to a later step.
  useEffect(() => {
    const target = pendingFocus.current;
    pendingFocus.current = undefined;
    if (target) focusInput((target === 'code' ? codeInputRef : addressInputRef).current);
  });

  // Tells the seller when the settled session first reports the address as verified; a visit that starts verified announces nothing.
  useEffect(() => {
    if (isSettled && isEmailVerified && !wasVerified.current) {
      announceOnIos(ACCOUNT_EMAIL_STRINGS.verifiedAnnouncement);
    }
    if (isSettled) wasVerified.current = isEmailVerified;
  }, [isSettled, isEmailVerified]);

  /** Moves to a phase synchronously for handlers and through state for rendering. */
  const enterPhase = useCallback((next: FlowPhase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  /** Abandons the running step: its result is ignored, the phase is idle and no code is kept. */
  const retireStep = useCallback(() => {
    generation.current += 1;
    enterPhase(FLOW_PHASE.IDLE);
    setCode('');
    setError(undefined);
  }, [enterPhase]);

  // A session that is refreshing or failed is not trusted to authorise a write, so a plain step is retired.
  useLayoutEffect(() => {
    const proofChanged =
      priorDispatchProof.current !== dispatchProof || priorEmailProof.current !== emailProof;
    priorDispatchProof.current = dispatchProof;
    priorEmailProof.current = emailProof;
    if ((!isSettled || proofChanged) && !RECONCILING_PHASES.includes(phaseRef.current))
      retireStep();
  }, [isSettled, dispatchProof, emailProof, retireStep]);

  // Releases a server-imposed resend wait on time, and never after the screen is gone.
  useEffect(() => {
    if (!resendLock) return;
    const timer = setTimeout(() => setResendLock(undefined), resendLock.seconds * 1000);
    return () => clearTimeout(timer);
  }, [resendLock]);

  // Gives up waiting for the refreshed session so the seller can check again instead of seeing a spinner forever.
  useEffect(() => {
    if (phase !== FLOW_PHASE.CONFIRMING) return;
    const timer = setTimeout(
      () => enterPhase(FLOW_PHASE.UNCONFIRMED),
      SESSION_CONFIRMATION_TIMEOUT_MS
    );
    return () => clearTimeout(timer);
  }, [phase, enterPhase]);

  /** Reports whether this callback belongs to the live render of the current flow. */
  function isLiveRender() {
    return registration.current === renderToken;
  }

  /** A new write needs the live render, a settled session and no step already running or awaiting the session. */
  function canStartWrite() {
    return (
      isLiveRender() &&
      isDispatchCurrent() &&
      isSettled &&
      phaseRef.current === FLOW_PHASE.IDLE &&
      !isVerificationUnresolved(identity)
    );
  }

  /** Starts a request and returns the generation token its result must still match. */
  function beginRequest(nextPhase: FlowPhase) {
    enterPhase(nextPhase);
    setError(undefined);
    return generation.current;
  }

  /** Asks the session to re-read so verified status comes from the server rather than this screen. */
  async function refreshSession() {
    try {
      const current = committedRefresh.current;
      if (current?.isCurrent()) await current.refetch();
    } catch {
      // The confirmation timeout reports a refresh that never lands.
    }
  }

  /** Sends or resends a code to the validated address and keeps it fixed during code entry. */
  async function sendCode() {
    if (!canStartWrite()) return;
    if (!targetParsed.success) {
      setError({ message: ACCOUNT_EMAIL_STRINGS.invalidEmail, field: 'address' });
      pendingFocus.current = 'address';
      return;
    }
    if (isResendLocked) return;

    const email = targetParsed.data;
    const token = beginRequest(FLOW_PHASE.SENDING);
    if (!isDispatchCurrent()) {
      enterPhase(FLOW_PHASE.IDLE);
      return;
    }
    const result = await runAuthRequest(() =>
      email === sessionEmail
        ? authClient.emailOtp.sendVerificationOtp({ email })
        : authClient.emailOtp.requestEmailChange({ email })
    );
    if (generation.current !== token || !isDispatchCurrent()) return;

    enterPhase(FLOW_PHASE.IDLE);
    if (result.ok) {
      setRecipient(email);
      setCode('');
      pendingFocus.current = 'code';
      return;
    }
    setError({ message: result.error.message });
    if (result.error.retryAfterSeconds) {
      nextLockId.current += 1;
      setResendLock({ email, seconds: result.error.retryAfterSeconds, id: nextLockId.current });
    }
  }

  /** Verifies the code for the address shown on screen, then waits for the session to confirm it. */
  async function verifyCode() {
    if (!canStartWrite() || !recipient) return;
    const parsed = verificationCodeSchema.safeParse(code);
    if (!parsed.success) {
      setError({ message: `Enter the ${OTP_LENGTH}-digit code.`, field: 'code' });
      pendingFocus.current = 'code';
      return;
    }

    // The record is made before the request leaves so a lost, late or orphaned outcome can never be mistaken for "nothing happened".
    const token = beginRequest(FLOW_PHASE.VERIFYING);
    if (!isDispatchCurrent()) {
      enterPhase(FLOW_PHASE.IDLE);
      return;
    }
    markVerificationUnresolved(identity);
    const input = { email: recipient, code: parsed.data };
    let httpStatus: number | undefined;
    const result = await runAuthRequest(async () => {
      const outcome =
        recipient === sessionEmail
          ? await authClient.emailOtp.verifyEmail(input)
          : await authClient.emailOtp.confirmEmailChange(input);
      httpStatus = (outcome.error as { status?: number } | null | undefined)?.status;
      return outcome;
    });
    if (generation.current !== token) return;

    // Only a definitive refusal proves nothing was applied; a lost, 5xx or unknown outcome may have committed.
    if (isDispatchCurrent() && !result.ok && isDefinitiveRejection(result.error.code, httpStatus)) {
      clearVerificationUnresolved(identity);
      enterPhase(FLOW_PHASE.IDLE);
      setError({ message: result.error.message, field: 'code' });
      pendingFocus.current = 'code';
      return;
    }
    setCode('');
    enterPhase(FLOW_PHASE.CONFIRMING);
    await refreshSession();
  }

  /** Re-reads the session after an unconfirmed update. */
  async function checkAgain() {
    if (!isLiveRender() || !isDispatchCurrent() || phaseRef.current !== FLOW_PHASE.UNCONFIRMED)
      return;
    setError(undefined);
    enterPhase(FLOW_PHASE.CONFIRMING);
    await refreshSession();
  }

  /** Returns to address entry, retiring a running send; refused while a verify or its session confirmation is pending. */
  function editAddress() {
    if (!isLiveRender() || RECONCILING_PHASES.includes(phaseRef.current)) return;
    retireStep();
    setAddress(recipient);
    setRecipient(undefined);
    pendingFocus.current = 'address';
  }

  /** Abandons a send that is still running and keeps the address as typed. */
  function cancelSending() {
    if (!isLiveRender() || phaseRef.current !== FLOW_PHASE.SENDING) return;
    retireStep();
    pendingFocus.current = 'address';
  }

  return (
    <Screen className="mx-auto w-full max-w-lg">
      <EmailHeading />
      {isSettled && isEmailVerified ? (
        <Text accessibilityLiveRegion="polite" selectable>
          {currentEmail} · Verified
        </Text>
      ) : !isSettled ? (
        <>
          <Text
            accessibilityRole={
              hasSessionError && phase !== FLOW_PHASE.CONFIRMING ? 'alert' : 'progressbar'
            }
            accessibilityLiveRegion="polite"
            accessibilityState={{ busy: !(hasSessionError && phase !== FLOW_PHASE.CONFIRMING) }}
          >
            {phase === FLOW_PHASE.CONFIRMING
              ? ACCOUNT_EMAIL_STRINGS.confirming
              : hasSessionError
                ? ACCOUNT_EMAIL_STRINGS.sessionUnavailable
                : ACCOUNT_EMAIL_STRINGS.checkingSession}
          </Text>
        </>
      ) : phase === FLOW_PHASE.CONFIRMING ? (
        <Text
          accessibilityRole="progressbar"
          accessibilityLiveRegion="polite"
          accessibilityState={{ busy: true }}
        >
          {ACCOUNT_EMAIL_STRINGS.confirming}
        </Text>
      ) : phase === FLOW_PHASE.UNCONFIRMED ? (
        <>
          <Text accessibilityRole="alert">{ACCOUNT_EMAIL_STRINGS.unconfirmed}</Text>
          <Button label="Check again" onPress={() => void checkAgain()} />
        </>
      ) : recipient ? (
        <>
          <FormField
            label="Verification code"
            hint={`Enter the code sent to ${recipient}.`}
            error={error?.field === 'code' ? error.message : undefined}
          >
            <TextInput
              ref={codeInputRef}
              value={code}
              onChangeText={setCode}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={OTP_LENGTH}
              editable={phase !== FLOW_PHASE.VERIFYING}
            />
          </FormField>
          <Button
            label="Verify email"
            loading={phase === FLOW_PHASE.VERIFYING}
            disabled={phase === FLOW_PHASE.SENDING}
            onPress={() => void verifyCode()}
          />
          <Button
            label="Resend code"
            disabled={isBusy || isResendLocked}
            variant="secondary"
            onPress={() => void sendCode()}
          />
          <Button
            label="Edit email address"
            disabled={isReconciling}
            variant="secondary"
            onPress={editAddress}
          />
        </>
      ) : (
        <>
          <FormField
            label="Email address"
            error={error?.field === 'address' ? error.message : undefined}
          >
            <TextInput
              ref={addressInputRef}
              value={address ?? initialAddress}
              onChangeText={setAddress}
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              editable={!isBusy}
            />
          </FormField>
          <Button
            label="Send verification code"
            loading={phase === FLOW_PHASE.SENDING}
            disabled={isResendLocked}
            onPress={() => void sendCode()}
          />
          {phase === FLOW_PHASE.SENDING ? (
            <Button label="Cancel" variant="secondary" onPress={cancelSending} />
          ) : null}
        </>
      )}
      {isSettled && error && !error.field ? (
        <Text accessibilityRole="alert">{error.message}</Text>
      ) : null}
    </Screen>
  );
}
