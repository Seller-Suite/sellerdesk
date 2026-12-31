import type { ReceiptHealth } from '@repo/contracts';
import { Box, Card, Text } from '@repo/ui';

import { CHECK_LABELS, READINESS_STRINGS, STATE_LABELS, STATE_TEXT_CLASSES } from '../constants';

type Props = { checks: ReceiptHealth['checks'] };

/** Lists every readiness check with its state written out, so meaning never depends on colour alone. */
export function ReadinessChecks({ checks }: Props) {
  const hasUnchecked = checks.some((check) => check.state === 'not_checked');
  return (
    <Card testID="readiness-checks">
      <Text accessibilityRole="header" variant="title">
        {READINESS_STRINGS.checksHeading}
      </Text>
      {checks.map(({ key, state }) => (
        <Box key={key} className="gap-1 border-b border-border pb-3" testID={`check-${key}`}>
          <Box className="flex-row flex-wrap items-center justify-between gap-2">
            <Text variant="label">{CHECK_LABELS[key].title}</Text>
            <Text className={STATE_TEXT_CLASSES[state]} variant="label">
              {STATE_LABELS[state]}
            </Text>
          </Box>
          <Text className="text-muted-foreground" variant="caption">
            {CHECK_LABELS[key].detail}
          </Text>
        </Box>
      ))}
      {hasUnchecked ? (
        <Text className="text-muted-foreground" variant="caption">
          {READINESS_STRINGS.notCheckedNote}
        </Text>
      ) : null}
    </Card>
  );
}
