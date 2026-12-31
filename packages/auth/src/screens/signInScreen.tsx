import { AUTH_ERROR_CODES, emailAddressSchema, type SocialProvider } from '@repo/contracts';
import { useLayoutEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';

import { EmailSignInLayout } from '../components/emailSignInLayout/emailSignInLayout';
import { FormStepTransition } from '../components/formStepTransition/formStepTransition';
import { SignInCodePanel } from '../components/signInCodePanel';
import { SignInEmailPanel } from '../components/signInEmailPanel';
import { useSocialSignIn } from '../hooks/useSocialSignIn';
import type { AuthActionResult, SignInEmailFormValues, SignInScreenProps } from '../types';
import { describeAuthError } from '../utils';

import { SIGN_IN_STEPS } from './constants';
import type { SignInStep } from './types';

type Opening = { id: number; step: SignInStep; address: string };
type Pending = 'send' | 'social' | 'verify' | 'resend';
const RETIRED: AuthActionResult = {
  ok: false,
  error: { code: AUTH_ERROR_CODES.UNKNOWN, message: '' },
};
const UNCERTAIN = {
  ok: false,
  error: { code: AUTH_ERROR_CODES.NETWORK_ERROR, message: '' },
} as const satisfies AuthActionResult;

/** Runs sign-in as one current opening: the animated outgoing panel cannot act for an incoming challenge. */
export function SignInScreen({
  onBack,
  onSendCode,
  onSubmitCode,
  onSignedIn,
  onPasteFromClipboard,
  onSocialSignIn,
  providers,
}: SignInScreenProps) {
  const { control, handleSubmit, getValues } = useForm<SignInEmailFormValues>({
    defaultValues: { email: '' },
  });
  const [notice, setNotice] = useState<string>();
  const [opening, setOpening] = useState<Opening>({ id: 0, step: 'email', address: '' });
  const [pending, setPending] = useState<Pending>();
  const [controlRevision, setControlRevision] = useState(0);
  const [hasReturnedToEmail, setHasReturnedToEmail] = useState(false);
  const owner = useRef({
    opening,
    pending: undefined as Pending | undefined,
    mounted: false,
    completed: false,
    revision: 0,
  });
  useLayoutEffect(() => {
    const current = owner.current;
    current.mounted = true;
    return () => {
      current.mounted = false;
    };
  }, []);
  const renderRegistration = useRef<object | undefined>(undefined);
  const renderToken = {};
  useLayoutEffect(() => {
    renderRegistration.current = renderToken;
    return () => {
      renderRegistration.current = undefined;
    };
  });
  const actions = useRef({ onSendCode, onSubmitCode, onSignedIn, onSocialSignIn, onBack });
  useLayoutEffect(() => {
    actions.current = { onSendCode, onSubmitCode, onSignedIn, onSocialSignIn, onBack };
  });
  const social = useSocialSignIn(providers, onSocialSignIn);

  /** The exact opening and phase must still be current, including during a step animation. */
  const isCurrent = (expected: Opening) =>
    owner.current.mounted &&
    !owner.current.completed &&
    owner.current.opening.id === expected.id &&
    owner.current.opening.step === expected.step;
  /** Retires earlier render controls synchronously, including A → B → A email edits. */
  const advance = () => {
    owner.current.revision += 1;
    setControlRevision(owner.current.revision);
  };
  /** Rejects controls from earlier edits or requests, even before React has rendered again. */
  const isCurrentControl = () => controlRevision === owner.current.revision;
  /** Claims the single shared action slot before validation, any await, or a state update. */
  const claim = (expected: Opening, action: Pending) => {
    if (!isCurrent(expected) || !isCurrentControl() || owner.current.pending !== undefined)
      return false;
    owner.current.pending = action;
    advance();
    setPending(action);
    return true;
  };
  /** Releases only the slot of the opening that made the request. */
  const release = (expected: Opening, action: Pending) => {
    if (!isCurrent(expected) || owner.current.pending !== action) return;
    owner.current.pending = undefined;
    advance();
    setPending(undefined);
  };
  /** Retires the old opening synchronously, even while its panel is still animating out. */
  const move = (step: SignInStep, address = '') => {
    const next = { id: owner.current.opening.id + 1, step, address };
    owner.current.opening = next;
    owner.current.pending = undefined;
    advance();
    setPending(undefined);
    setOpening(next);
  };
  /** Accepts an email edit only from this idle email opening, then retires old send/Enter controls. */
  function editEmail() {
    if (
      opening.step !== 'email' ||
      !isCurrent(opening) ||
      renderRegistration.current !== renderToken ||
      owner.current.pending !== undefined
    )
      return false;
    advance();
    return true;
  }
  /** Sends one explicit request to the validated address; stale validation or an uncertain failure cannot open a code step. */
  async function sendCode() {
    const action = onSendCode;
    if (opening.step !== 'email' || !claim(opening, 'send')) return;
    setNotice(undefined);
    try {
      await handleSubmit(async ({ email }) => {
        if (!isCurrent(opening) || owner.current.pending !== 'send') return;
        const parsed = emailAddressSchema.safeParse(email);
        const latest = emailAddressSchema.safeParse(getValues('email'));
        if (!parsed.success || !latest.success || parsed.data !== latest.data) return;
        if (
          !isCurrent(opening) ||
          owner.current.pending !== 'send' ||
          actions.current.onSendCode !== action
        )
          return;
        let result: AuthActionResult;
        try {
          result = await action(parsed.data);
        } catch {
          result = UNCERTAIN;
        }
        if (!isCurrent(opening) || owner.current.pending !== 'send') return;
        if (result.ok) move('code', parsed.data);
        else setNotice(describeAuthError(result.error));
      })();
    } catch {
      if (isCurrent(opening)) setNotice(describeAuthError(UNCERTAIN.error));
    } finally {
      release(opening, 'send');
    }
  }
  /** Starts only one user-selected social operation, never alongside email delivery. */
  async function selectSocialProvider(provider: SocialProvider) {
    const action = onSocialSignIn;
    if (opening.step !== 'email' || !claim(opening, 'social')) return;
    setNotice(undefined);
    try {
      const isCurrentSocial = () =>
        isCurrent(opening) &&
        owner.current.pending === 'social' &&
        actions.current.onSocialSignIn === action;
      if (isCurrentSocial()) await social.signInWith(provider, isCurrentSocial);
    } finally {
      release(opening, 'social');
    }
  }
  /** Changes the email only from the current idle code opening; a pending verify/resend cannot be abandoned into another challenge. */
  function changeEmail() {
    if (
      opening.step !== 'code' ||
      !isCurrent(opening) ||
      !isCurrentControl() ||
      owner.current.pending !== undefined
    )
      return;
    setHasReturnedToEmail(true);
    setNotice(undefined);
    move('email', opening.address);
  }
  /** The initial Back action retires this opening before navigation. */
  function leave() {
    if (opening.step !== 'email' || !isCurrent(opening) || !isCurrentControl()) return;
    owner.current.completed = true;
    actions.current.onBack?.();
  }
  /** Sends or verifies within this exact code opening; the accepted verify keeps its slot until the current panel completes. */
  async function challengeAction(
    action: 'verify' | 'resend',
    code?: string
  ): Promise<AuthActionResult> {
    const verify = onSubmitCode;
    const resend = onSendCode;
    if (
      opening.step !== 'code' ||
      (action === 'verify' && code === undefined) ||
      !claim(opening, action)
    )
      return RETIRED;
    if (
      !isCurrent(opening) ||
      owner.current.pending !== action ||
      (action === 'verify'
        ? actions.current.onSubmitCode !== verify
        : actions.current.onSendCode !== resend)
    ) {
      release(opening, action);
      return RETIRED;
    }
    let result: AuthActionResult;
    try {
      result =
        action === 'verify' && code !== undefined
          ? await verify({ email: opening.address, code })
          : await resend(opening.address);
    } catch {
      result = UNCERTAIN;
    }
    if (!isCurrent(opening) || owner.current.pending !== action) return RETIRED;
    if (action !== 'verify' || !result.ok) release(opening, action);
    return result;
  }
  /** Navigates once, only from the current accepted verify; later retained handlers and completions do nothing. */
  function complete() {
    if (!isCurrent(opening) || owner.current.pending !== 'verify') return;
    owner.current.completed = true;
    actions.current.onSignedIn();
  }

  return (
    <EmailSignInLayout onBack={opening.step === 'code' || !onBack ? undefined : leave}>
      <FormStepTransition step={opening.step} order={SIGN_IN_STEPS}>
        {(shownStep) =>
          shownStep === 'code' ? (
            <SignInCodePanel
              key={opening.step === 'code' ? opening.id : opening.id - 1}
              email={opening.address}
              isCurrent={() => opening.step === 'code' && isCurrent(opening)}
              onChangeEmail={changeEmail}
              onResend={() => challengeAction('resend')}
              onVerify={(code) => challengeAction('verify', code)}
              onSignedIn={complete}
              onPasteFromClipboard={onPasteFromClipboard}
            />
          ) : (
            <SignInEmailPanel
              autoFocusEmail={hasReturnedToEmail}
              bannerMessage={notice ?? social.error}
              control={control}
              isSubmitBlocked={opening.step !== 'email' || pending !== undefined}
              isSubmitting={pending === 'send'}
              onEmailEdit={editEmail}
              onSelectProvider={selectSocialProvider}
              onSendCode={sendCode}
              pendingProvider={social.pendingProvider}
            />
          )
        }
      </FormStepTransition>
    </EmailSignInLayout>
  );
}
