import { CHANNEL_STATES, RECEIPT_STATES, type ReceiptHealth } from '@repo/contracts';
import { Box, Card, Text } from '@repo/ui';

import { CHANNEL_STATUS_LABELS, READINESS_STRINGS, RECEIPT_STATUS_LABELS } from '../constants';
import { formatAge, formatTimestamp } from '../utils';

type Props = { receipts: ReceiptHealth['receipts']; channels: ReceiptHealth['channels'] };

/** One label and its count, readable as a single phrase by a screen reader. */
function CountRow({
  label,
  value,
  testID,
}: {
  label: string;
  value: string | number;
  testID: string;
}) {
  return (
    <Box
      accessible
      accessibilityLabel={`${label}: ${value}`}
      className="flex-row items-center justify-between gap-2"
      testID={testID}
    >
      <Text className="text-muted-foreground" variant="caption">
        {label}
      </Text>
      <Text variant="label">{value}</Text>
    </Box>
  );
}

/** Shows how many received events are in each state, how old the oldest unfinished one is, and the channel states. */
export function ReceiptCounts({ receipts, channels }: Props) {
  const age = receipts.oldestUnfinishedAgeSeconds;
  return (
    <Card testID="receipt-counts">
      <Text accessibilityRole="header" variant="title">
        {READINESS_STRINGS.receiptsHeading}
      </Text>
      <Box className="gap-2">
        {RECEIPT_STATES.map((status) => (
          <CountRow
            key={status}
            label={RECEIPT_STATUS_LABELS[status]}
            testID={`receipt-${status}`}
            value={receipts.byStatus[status]}
          />
        ))}
        <CountRow
          label={READINESS_STRINGS.oldestLabel}
          testID="receipt-oldest"
          value={age === null ? READINESS_STRINGS.oldestNone : formatAge(age)}
        />
        <CountRow
          label={READINESS_STRINGS.lastProcessedLabel}
          testID="receipt-last-processed"
          value={
            receipts.lastProcessedAt
              ? formatTimestamp(receipts.lastProcessedAt)
              : READINESS_STRINGS.lastProcessedNone
          }
        />
      </Box>
      <Text accessibilityRole="header" variant="label">
        {READINESS_STRINGS.channelsHeading}
      </Text>
      {channels.total === 0 ? (
        <Text className="text-muted-foreground" variant="caption">
          {READINESS_STRINGS.noChannels}
        </Text>
      ) : (
        <Box className="gap-2">
          {CHANNEL_STATES.filter((state) => channels.byStatus[state] > 0).map((state) => (
            <CountRow
              key={state}
              label={CHANNEL_STATUS_LABELS[state]}
              testID={`channel-${state}`}
              value={channels.byStatus[state]}
            />
          ))}
        </Box>
      )}
    </Card>
  );
}
