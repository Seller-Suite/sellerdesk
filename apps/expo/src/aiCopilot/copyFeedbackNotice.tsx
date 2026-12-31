import { Text } from '@repo/ui';

import { AI_COPILOT_STRINGS } from './constants';
import type { CopyOutcome } from './useCopyFeedback';

/** Announces whether the last copy worked; renders nothing before the first attempt. */
export function CopyFeedbackNotice({ outcome }: { outcome: CopyOutcome }) {
  if (outcome === 'idle') {
    return null;
  }
  return (
    <Text
      accessibilityLiveRegion="polite"
      className={outcome === 'copied' ? 'text-success' : 'text-destructive'}
      variant="bodyCompact"
    >
      {outcome === 'copied' ? AI_COPILOT_STRINGS.COPIED : AI_COPILOT_STRINGS.COPY_FAILED}
    </Text>
  );
}
