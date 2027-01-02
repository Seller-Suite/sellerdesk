import {
  INBOX_CHANNEL_TYPES,
  RECEIPT_ERROR_CODES,
  WEBHOOK_KINDS,
  type ReceiptHealth,
} from '@repo/contracts';
import { Box, Card, Pressable, Text } from '@repo/ui';
import { useState } from 'react';

import {
  BREAKDOWN_ERROR_LABELS,
  EVENT_TYPE_LABELS,
  READINESS_STRINGS,
  SOURCE_LABELS,
} from '../constants';

type Props = Pick<
  ReceiptHealth['receipts'],
  'bySource' | 'byEventType' | 'failedByError' | 'deadByError'
>;

/** Render each closed category, including actual zero counts. Never infer a provider status,
 * totals, percentages or a reason from absent details. No identifiers or raw errors are accepted. */
function CountGroup<Key extends string>({
  heading,
  prefix,
  keys,
  counts,
  labels,
}: {
  heading: string;
  prefix: string;
  keys: readonly Key[];
  counts: Record<Key, number>;
  labels: Record<Key, string>;
}) {
  return (
    <Box className="gap-2">
      <Text accessibilityRole="header" variant="label">
        {heading}
      </Text>
      {keys.map((key) => (
        <Box
          accessible
          accessibilityLabel={`${heading}, ${labels[key]}: ${counts[key]}`}
          className="flex-row items-center justify-between gap-3"
          key={key}
          testID={`receipt-breakdown-${prefix}-${key}`}
        >
          <Text className="min-w-0 flex-1 text-muted-foreground" variant="bodyCompact">
            {labels[key]}
          </Text>
          <Text variant="label">{String(counts[key])}</Text>
        </Box>
      ))}
    </Box>
  );
}

/** Local disclosure of the exact existing actor-bound snapshot. It owns no request, persistence,
 * provider connection or retry action; its parent unmounts it on refresh, refusal or retirement. */
export function ReceiptBreakdown({ bySource, byEventType, failedByError, deadByError }: Props) {
  const [expanded, setExpanded] = useState(false);
  const label = expanded ? READINESS_STRINGS.breakdownHide : READINESS_STRINGS.breakdownShow;
  return (
    <Card testID="receipt-breakdown">
      <Text accessibilityRole="header" variant="title">
        {READINESS_STRINGS.breakdownHeading}
      </Text>
      <Text className="text-muted-foreground" variant="caption">
        {READINESS_STRINGS.breakdownScope}
      </Text>
      <Pressable
        accessibilityLabel={label}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        className="min-h-11 items-center justify-center rounded-sm border border-border px-3"
        onPress={() => setExpanded((current) => !current)}
      >
        <Text variant="label">{label}</Text>
      </Pressable>
      {expanded ? (
        <Box className="gap-4" testID="receipt-breakdown-details">
          <Text className="text-muted-foreground" variant="caption">
            {READINESS_STRINGS.breakdownZero}
          </Text>
          <CountGroup
            heading={READINESS_STRINGS.breakdownSource}
            prefix="source"
            keys={INBOX_CHANNEL_TYPES}
            counts={bySource}
            labels={SOURCE_LABELS}
          />
          <CountGroup
            heading={READINESS_STRINGS.breakdownEvent}
            prefix="event"
            keys={WEBHOOK_KINDS}
            counts={byEventType}
            labels={EVENT_TYPE_LABELS}
          />
          <CountGroup
            heading={READINESS_STRINGS.breakdownRetrying}
            prefix="retry"
            keys={RECEIPT_ERROR_CODES}
            counts={failedByError}
            labels={BREAKDOWN_ERROR_LABELS}
          />
          <CountGroup
            heading={READINESS_STRINGS.breakdownParked}
            prefix="parked"
            keys={RECEIPT_ERROR_CODES}
            counts={deadByError}
            labels={BREAKDOWN_ERROR_LABELS}
          />
        </Box>
      ) : null}
    </Card>
  );
}
