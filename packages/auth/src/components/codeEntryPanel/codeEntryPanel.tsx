import { Banner, Button, Text, TextLink } from '@repo/ui';
import { View } from 'react-native';

import type { CodeVerification } from '../../hooks/useCodeVerification';
import { formatCountdown } from '../../utils';
import { AuthFormShell } from '../authFormShell';
import { BackLink } from '../backLink';
import { CodeInput } from '../codeInput';
import { ResendCodeControl } from '../resendCodeControl';

import {
  CODE_EXPIRY_NOTE,
  CODE_ENTRY_STATUS_COPY,
  CODE_INCOMPLETE_HINT,
  CODE_PASTE_LABEL,
  CODE_RESEND_AVAILABLE_NOTE,
  CODE_SEND_NEW_LABEL,
  CODE_SPAM_NOTE,
} from './constants';
import type { CodeEntryCopy } from './types';

export type CodeEntryPanelProps = {
  verification: CodeVerification;
  copy: CodeEntryCopy;
  onBack: () => void;
  onPasteFromClipboard?: () => void;
};

// Six-digit code form shared by email verification and password recovery; the expired state turns the action into a new-code request.
export function CodeEntryPanel({
  copy,
  onBack,
  onPasteFromClipboard,
  verification,
}: CodeEntryPanelProps) {
  const isExpired = verification.status === 'expired';
  const statusCopy =
    verification.status === 'default' ? undefined : CODE_ENTRY_STATUS_COPY[verification.status];
  const submitButtonLabel = isExpired ? CODE_SEND_NEW_LABEL : copy.submitLabel;
  const isSubmitDisabled = isExpired
    ? verification.countdown.isRunning || verification.isResending
    : !verification.canSubmit;
  const submitHint = !isExpired && !verification.canSubmit ? CODE_INCOMPLETE_HINT : undefined;

  return (
    <AuthFormShell
      banner={verification.notice ? <Banner tone="error">{verification.notice}</Banner> : undefined}
      footer={
        // The spam reminder is 14/20 on native and 12/16 from lg, matching the Figma frames for each layout.
        <Text className="text-muted-foreground lg:text-caption" variant="bodyCompact">
          {CODE_SPAM_NOTE}
        </Text>
      }
      heading={statusCopy?.heading ?? copy.heading}
      leading={<BackLink label={copy.backLabel} onPress={onBack} />}
      spacing="loose"
      subtitle={copy.description}
    >
      {/* The paste shortcut appears only while the code is being entered; incorrect and expired states hide it. */}
      {onPasteFromClipboard && verification.status === 'default' ? (
        <TextLink
          className="self-start"
          onPress={onPasteFromClipboard}
          underline={false}
          variant="label"
        >
          {CODE_PASTE_LABEL}
        </TextLink>
      ) : null}
      <View className="w-full gap-6">
        <CodeInput
          disabled={verification.isVerifying}
          invalid={verification.status !== 'default'}
          onChangeValue={verification.changeCode}
          onSubmitEditing={isExpired ? undefined : verification.submitCode}
          value={verification.code}
        />
        {statusCopy ? (
          <Text className="text-destructive" variant="bodyCompact">
            {statusCopy.error}
          </Text>
        ) : (
          <Text className="text-muted-foreground" variant="bodyCompact">
            {CODE_EXPIRY_NOTE}
          </Text>
        )}
      </View>
      <Button
        accessibilityHint={submitHint}
        disabled={isSubmitDisabled}
        label={submitButtonLabel}
        loading={isExpired ? verification.isResending : verification.isVerifying}
        onPress={isExpired ? verification.resendCode : verification.submitCode}
      />
      {isExpired ? (
        <Text className="text-muted-foreground" variant="bodyCompact">
          {verification.countdown.isRunning
            ? `Resend code in ${formatCountdown(verification.countdown.remainingSeconds)}`
            : CODE_RESEND_AVAILABLE_NOTE}
        </Text>
      ) : (
        <ResendCodeControl
          countdown={verification.countdown}
          disabled={verification.isResending}
          onResend={verification.resendCode}
        />
      )}
    </AuthFormShell>
  );
}
