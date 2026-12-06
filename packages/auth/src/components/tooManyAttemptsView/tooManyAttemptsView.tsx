import { Button, Text, TextLink } from '@repo/ui';

import { AuthFormShell } from '../authFormShell';
import { BackLink } from '../backLink';
import { useCountdown } from '../../hooks/useCountdown';
import { formatCountdown, formatMinutes, wholeMinutesRoundedUp } from '../../utils';

import {
  TOO_MANY_ATTEMPTS_BACK_LABEL,
  TOO_MANY_ATTEMPTS_HEADING,
  TOO_MANY_ATTEMPTS_NOTE,
  TOO_MANY_ATTEMPTS_SUBTITLE,
} from './constants';

export type TooManyAttemptsViewProps = {
  retryAfterSeconds: number;
  onBackToSignIn: () => void;
  /** Label for the top back link. */
  topLinkLabel?: string;
  onRetry: () => void;
};

// Lockout panel: states the wait in whole minutes, and a retry button that counts down live and enables when the lock ends.
export function TooManyAttemptsView({
  onBackToSignIn,
  onRetry,
  topLinkLabel = TOO_MANY_ATTEMPTS_BACK_LABEL,
  retryAfterSeconds,
}: TooManyAttemptsViewProps) {
  const countdown = useCountdown(retryAfterSeconds);
  const waitMinutes = formatMinutes(wholeMinutesRoundedUp(retryAfterSeconds));
  const retryLabel = countdown.isRunning
    ? `Try again in ${formatCountdown(countdown.remainingSeconds)}`
    : 'Try again';

  return (
    <AuthFormShell
      footer={
        // The note is 14/20 on native and 12/16 from lg, matching the Figma frames for each layout.
        <Text className="text-muted-foreground lg:text-caption" variant="bodyCompact">
          {TOO_MANY_ATTEMPTS_NOTE}
        </Text>
      }
      heading={TOO_MANY_ATTEMPTS_HEADING}
      leading={<BackLink label={topLinkLabel} onPress={onBackToSignIn} />}
      spacing="loose"
      subtitle={
        <Text className="text-muted-foreground" variant="body">
          {TOO_MANY_ATTEMPTS_SUBTITLE}
        </Text>
      }
    >
      <Text className="text-destructive" variant="bodyCompact">
        {`Try again in ${waitMinutes}. Requesting another code won’t reset this limit.`}
      </Text>
      <Button
        disabled={countdown.isRunning}
        label={retryLabel}
        onPress={onRetry}
        variant="primary"
      />
      <Text className="text-muted-foreground" variant="bodyCompact">
        Need help? Contact support.
      </Text>
      <TextLink onPress={onBackToSignIn} underline={false} variant="label">
        {TOO_MANY_ATTEMPTS_BACK_LABEL}
      </TextLink>
    </AuthFormShell>
  );
}
