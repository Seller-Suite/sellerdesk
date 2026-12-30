import type { ReceiptHealth } from '@repo/contracts';
import { Box, Card, Text } from '@repo/ui';

import {
  ERROR_CODE_LABELS,
  EVENT_TYPE_LABELS,
  READINESS_STRINGS,
  SOURCE_LABELS,
} from '../constants';
import { formatTimestamp } from '../utils';

type Props = { dead: ReceiptHealth['recentDead']; total: number };

/** Lists the most recent dead receipts by channel type, event type, reason and time; identifiers and content never reach it. */
export function DeadReceiptList({ dead, total }: Props) {
  return (
    <Card testID="dead-receipts">
      <Text accessibilityRole="header" variant="title">
        {READINESS_STRINGS.deadHeading}
      </Text>
      {dead.length === 0 ? (
        <Text className="text-muted-foreground" variant="caption">
          {READINESS_STRINGS.deadEmpty}
        </Text>
      ) : (
        <>
          <Text className="text-muted-foreground" variant="caption">
            {READINESS_STRINGS.deadIntro}
          </Text>
          <Text variant="label">{`Showing ${dead.length} of ${total}`}</Text>
          {dead.map((item, index) => (
            <Box
              // The list has no identifiers by design; the position in a newest-first list is the key.
              key={index}
              className="gap-1 border-b border-border pb-3"
              testID="dead-receipt"
            >
              <Text variant="label">{`${SOURCE_LABELS[item.source]} · ${EVENT_TYPE_LABELS[item.eventType]}`}</Text>
              <Text className="text-destructive" variant="caption">
                {ERROR_CODE_LABELS[item.errorCode]}
              </Text>
              <Text className="text-muted-foreground" variant="caption">
                {`Received ${formatTimestamp(item.receivedAt)} · parked ${formatTimestamp(item.parkedAt)} after ${item.attempts} tries`}
              </Text>
            </Box>
          ))}
        </>
      )}
    </Card>
  );
}
