import type { AiCopilotProposal } from '@repo/contracts';
import { Banner, Button, Text } from '@repo/ui';
import { View } from 'react-native';

import { AI_COPILOT_STRINGS, HANDOFF_REASON_LABELS } from './constants';

type HandoffReviewProps = {
  proposal: Extract<AiCopilotProposal, { kind: 'handoff' }>;
  onDismiss: () => void;
};

/** Shows why the assistant wants a person to take over; the summary is for the seller only. */
export function HandoffReview({ proposal, onDismiss }: HandoffReviewProps) {
  return (
    <View className="gap-3">
      <Text variant="label">{AI_COPILOT_STRINGS.HANDOFF_TITLE}</Text>
      <Banner tone="info">{HANDOFF_REASON_LABELS[proposal.reason]}</Banner>
      <Text>{proposal.summary}</Text>
      <View className="flex-row flex-wrap gap-2">
        <Button label={AI_COPILOT_STRINGS.DISMISS} variant="secondary" onPress={onDismiss} />
      </View>
    </View>
  );
}
