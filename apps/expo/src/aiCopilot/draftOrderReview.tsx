import type { AiCopilotDraftLine } from '@repo/contracts';
import { Banner, Button, Text } from '@repo/ui';
import { View } from 'react-native';

import { AI_COPILOT_STRINGS } from './constants';
import { CopyFeedbackNotice } from './copyFeedbackNotice';
import type { CopyText } from './types';
import { useCopyFeedback } from './useCopyFeedback';
import { buildDraftSummaryText, describeDraftLine, formatDraftMoney, sumDraftLines } from './utils';

type DraftOrderReviewProps = {
  lines: readonly AiCopilotDraftLine[];
  copyText: CopyText;
  onReject: () => void;
};

/** Shows a draft order with the catalog's current price and stock. It can be copied or rejected, never created here. */
export function DraftOrderReview({ lines, copyText, onReject }: DraftOrderReviewProps) {
  const { outcome, copy } = useCopyFeedback(copyText);
  const total = sumDraftLines(lines);

  return (
    <View className="gap-3">
      <Banner tone="info">{AI_COPILOT_STRINGS.ORDER_DRAFT}</Banner>
      {lines.map((line) => (
        <View
          key={line.variantId}
          accessible
          accessibilityLabel={`${line.quantity} of ${describeDraftLine(line)}`}
          className="gap-1 rounded-lg border border-border bg-card p-3"
        >
          <Text variant="label">{describeDraftLine(line)}</Text>
          <Text variant="bodyCompact">
            {line.quantity} × {formatDraftMoney(line.currency, line.unitPriceMinor)} ={' '}
            {formatDraftMoney(line.currency, line.quantity * line.unitPriceMinor)}
          </Text>
          <Text className="text-muted-foreground" variant="caption">
            {line.availableQuantity} available when checked
          </Text>
        </View>
      ))}
      {total ? (
        <Text variant="label">Total {formatDraftMoney(total.currency, total.totalMinor)}</Text>
      ) : null}
      <View className="flex-row flex-wrap gap-2">
        <Button
          label={AI_COPILOT_STRINGS.COPY_SUMMARY}
          onPress={() => void copy(buildDraftSummaryText(lines))}
        />
        <Button label={AI_COPILOT_STRINGS.REJECT} variant="ghost" onPress={onReject} />
      </View>
      <CopyFeedbackNotice outcome={outcome} />
    </View>
  );
}
