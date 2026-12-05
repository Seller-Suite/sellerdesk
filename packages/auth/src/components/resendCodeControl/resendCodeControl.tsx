import { Text, TextLink } from '@repo/ui';

import type { Countdown } from '../../hooks/useCountdown';
import { formatCountdown } from '../../utils';

export type ResendCodeControlProps = {
  countdown: Countdown;
  disabled?: boolean;
  onResend: () => void;
};

// Shows the time left before a new code can be requested, then a Resend link once the cooldown has ended.
export function ResendCodeControl({
  countdown,
  disabled = false,
  onResend,
}: ResendCodeControlProps) {
  if (countdown.isRunning) {
    return (
      <Text className="text-muted-foreground" variant="bodyCompact">
        {`Resend code in ${formatCountdown(countdown.remainingSeconds)}`}
      </Text>
    );
  }

  return (
    <TextLink disabled={disabled} onPress={onResend} underline={false} variant="label">
      Resend code
    </TextLink>
  );
}
