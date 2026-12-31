import { Banner, Box, Text, TextLink } from '@repo/ui';

import { HEADING_FONT_STYLE, SIGN_IN_COPY } from '../../screens/constants';
import { useCodeVerification } from '../../hooks/useCodeVerification';
import type { SignInCodePanelProps } from '../../types';
import { formatCountdown } from '../../utils';
import { CodeInput } from '../codeInput';
import { EmailAuthAction } from '../emailSignInLayout/emailSignInLayout';
import { TooManyAttemptsView } from '../tooManyAttemptsView';

/** Shows the sign-in code step inside the shared layout, applying code entry, resend and lockout behavior. */
export function SignInCodePanel({
  email,
  isCurrent,
  onChangeEmail,
  onPasteFromClipboard,
  onResend,
  onSignedIn,
  onVerify,
}: SignInCodePanelProps) {
  const verification = useCodeVerification({
    verifyCode: onVerify,
    resendCode: onResend,
    onVerified: onSignedIn,
    readClipboard: onPasteFromClipboard,
    isCurrent,
  });
  const expired = verification.status === 'expired';
  const resendBlocked =
    verification.countdown.isRunning || verification.isResending || verification.isVerifying;
  const statusMessage = expired
    ? SIGN_IN_COPY.expired
    : verification.status === 'incorrect'
      ? SIGN_IN_COPY.incorrect
      : verification.notice;

  if (verification.lockout) {
    return (
      <TooManyAttemptsView
        key={verification.lockout.key}
        onBackToSignIn={onChangeEmail}
        onRetry={verification.endLockout}
        retryAfterSeconds={verification.lockout.retryAfterSeconds}
        topLinkLabel={SIGN_IN_COPY.changeEmail}
      />
    );
  }

  return (
    <Box className="gap-8 lg:gap-7">
      <Box className="gap-3.5 lg:gap-1.5">
        <Text
          accessibilityRole="header"
          variant="display"
          className="text-foreground"
          style={HEADING_FONT_STYLE}
        >
          {SIGN_IN_COPY.codeHeading}
        </Text>
        <Text variant="bodyCompact" className="text-foreground">
          {SIGN_IN_COPY.codeDescription}
          <Text variant="label" className="text-foreground">
            {email}.
          </Text>
        </Text>
      </Box>
      <Box className="mt-2.5 lg:mt-0">
        <CodeInput
          autoFocus
          disabled={verification.isVerifying || verification.isResending}
          invalid={verification.status !== 'default'}
          onChangeValue={verification.changeCode}
          onSubmitEditing={expired ? undefined : verification.submitCode}
          value={verification.code}
        />
      </Box>
      {statusMessage ? <Banner tone="error">{statusMessage}</Banner> : null}
      <EmailAuthAction
        busy={verification.isVerifying}
        disabled={expired || !verification.canSubmit}
        label={SIGN_IN_COPY.submitCode}
        onPress={verification.submitCode}
      />
      <Box className="flex-row items-center justify-center gap-6">
        <TextLink
          disabled={resendBlocked}
          onPress={verification.resendCode}
          underline={false}
          variant="label"
        >
          <Text variant="bodyCompact" className="text-foreground">
            {verification.countdown.isRunning
              ? `${SIGN_IN_COPY.resendCode} (${formatCountdown(verification.countdown.remainingSeconds)})`
              : SIGN_IN_COPY.resendCode}
          </Text>
        </TextLink>
        <Box className="h-5 w-px bg-input" />
        <TextLink
          disabled={verification.isVerifying || verification.isResending}
          onPress={onChangeEmail}
          underline={false}
          variant="label"
        >
          {SIGN_IN_COPY.changeEmail}
        </TextLink>
      </Box>
    </Box>
  );
}
