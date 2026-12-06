import { emailAddressSchema, type SocialProvider } from '@repo/contracts';
import { useState } from 'react';
import { useForm } from 'react-hook-form';

import { EmailSignInLayout } from '../components/emailSignInLayout/emailSignInLayout';
import { FormStepTransition } from '../components/formStepTransition/formStepTransition';
import { SignInCodePanel } from '../components/signInCodePanel';
import { SignInEmailPanel } from '../components/signInEmailPanel';
import { useSocialSignIn } from '../hooks/useSocialSignIn';
import type { SignInEmailFormValues, SignInScreenProps } from '../types';
import { describeAuthError } from '../utils';

import { SIGN_IN_STEPS } from './constants';
import type { SignInStep } from './types';

/** Runs the whole sign-in flow on one page: the layout stays put while the form panel swaps from email entry to the code step. */
export function SignInScreen({
  onBack,
  onSendCode,
  onSubmitCode,
  onSignedIn,
  onPasteFromClipboard,
  onSocialSignIn,
  providers,
}: SignInScreenProps) {
  const {
    control,
    formState: { isSubmitting },
    handleSubmit,
  } = useForm<SignInEmailFormValues>({ defaultValues: { email: '' } });
  const [notice, setNotice] = useState<string>();
  const [step, setStep] = useState<SignInStep>('email');
  const [codeEmail, setCodeEmail] = useState('');
  const [hasReturnedToEmail, setHasReturnedToEmail] = useState(false);
  const social = useSocialSignIn(providers, onSocialSignIn);
  const isSubmitBlocked = isSubmitting || social.pendingProvider !== undefined;

  // Opens the code step only after the API accepts the delivery request.
  const sendCode = handleSubmit(async ({ email }) => {
    if (isSubmitBlocked) return;
    setNotice(undefined);
    const address = emailAddressSchema.parse(email);
    const result = await onSendCode(address);
    if (result.ok) {
      setCodeEmail(address);
      setStep('code');
    } else setNotice(describeAuthError(result.error));
  });

  /** Starts social sign-in and clears any previously displayed email error. */
  async function selectSocialProvider(provider: SocialProvider) {
    setNotice(undefined);
    await social.signInWith(provider);
  }

  /** Goes back to the email step with the last address still in the field and the cursor ready in it. */
  function changeEmail() {
    setHasReturnedToEmail(true);
    setStep('email');
  }

  return (
    <EmailSignInLayout onBack={step === 'code' ? changeEmail : onBack}>
      <FormStepTransition step={step} order={SIGN_IN_STEPS}>
        {(shownStep) =>
          shownStep === 'code' ? (
            <SignInCodePanel
              email={codeEmail}
              onChangeEmail={changeEmail}
              onResend={() => onSendCode(codeEmail)}
              onVerify={(code) => onSubmitCode({ email: codeEmail, code })}
              onSignedIn={onSignedIn}
              onPasteFromClipboard={onPasteFromClipboard}
            />
          ) : (
            <SignInEmailPanel
              autoFocusEmail={hasReturnedToEmail}
              bannerMessage={notice ?? social.error}
              control={control}
              isSubmitBlocked={isSubmitBlocked}
              isSubmitting={isSubmitting}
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
