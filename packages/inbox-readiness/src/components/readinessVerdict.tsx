import type { ReceiptHealth } from '@repo/contracts';
import { Box, Button, Text } from '@repo/ui';

import { OVERALL_LABELS, PROVIDER_VERIFICATION_NOTES, READINESS_STRINGS } from '../constants';
import { formatTimestamp } from '../utils';

type Props = { health: ReceiptHealth; isRefreshing: boolean; onRefresh: () => void };

/** The verdict and what it does not cover, when it was checked, and a refresh. Local checks passing never reads as Meta ready. */
export function ReadinessVerdict({ health, isRefreshing, onRefresh }: Props) {
  return (
    <Box className="gap-2" testID="readiness-overall">
      <Box className="flex-row flex-wrap items-center justify-between gap-2">
        <Box className="min-w-0 flex-1 gap-1">
          <Text accessibilityRole="header" variant="title">
            {OVERALL_LABELS[health.overall]}
          </Text>
          <Text className="text-muted-foreground" variant="caption">
            {`${READINESS_STRINGS.generatedLabel} ${formatTimestamp(health.generatedAt)}`}
          </Text>
        </Box>
        <Button
          label={READINESS_STRINGS.refreshLabel}
          loading={isRefreshing}
          onPress={onRefresh}
          size="sm"
          variant="secondary"
        />
      </Box>
      <Text className="text-muted-foreground" testID="readiness-provider-note" variant="caption">
        {PROVIDER_VERIFICATION_NOTES[health.providerVerification]}
      </Text>
    </Box>
  );
}
