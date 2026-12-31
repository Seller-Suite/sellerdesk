import { Banner, Box, Button, Skeleton, Text } from '@repo/ui';

import { READINESS_STRINGS } from '../constants';
import type { ReadinessErrorView } from '../types';

/** Placeholder blocks shaped like the cards that replace them. */
export function ReadinessLoading() {
  return (
    <Box
      accessibilityLabel={READINESS_STRINGS.loading}
      accessibilityRole="progressbar"
      className="gap-4"
      testID="readiness-loading"
    >
      <Skeleton height="title" width="half" />
      <Skeleton height="block" width="full" />
      <Skeleton height="block" width="full" />
    </Box>
  );
}

type FailureProps = { error: ReadinessErrorView; onRetry?: () => void };

/** A failed read in plain words, with a retry only when trying again can help. */
export function ReadinessFailure({ error, onRetry }: FailureProps) {
  const title =
    error.kind === 'forbidden'
      ? READINESS_STRINGS.forbiddenTitle
      : READINESS_STRINGS.loadErrorTitle;
  return (
    <Banner testID="readiness-error" tone={error.isAccessLost ? 'info' : 'error'}>
      <Box className="min-w-0 flex-1 gap-2">
        <Text variant="label">{title}</Text>
        <Text variant="caption">{error.message}</Text>
        {onRetry && !error.isAccessLost ? (
          <Box className="flex-row">
            <Button
              label={READINESS_STRINGS.retryLabel}
              onPress={onRetry}
              size="sm"
              variant="secondary"
            />
          </Box>
        ) : null}
      </Box>
    </Banner>
  );
}

/** Shown instead of any earlier snapshot while the device is offline; reads resume by themselves when it is back. */
export function ReadinessOffline() {
  return (
    <Banner testID="readiness-offline" tone="info">
      <Box className="min-w-0 flex-1 gap-2">
        <Text variant="label">{READINESS_STRINGS.offlineTitle}</Text>
        <Text variant="caption">{READINESS_STRINGS.offlineBody}</Text>
      </Box>
    </Banner>
  );
}

/** The production actor-bound transport is not available; do not imply a pending provider check. */
export function ReadinessUnavailable() {
  return (
    <Banner testID="readiness-unavailable" tone="info">
      <Box className="min-w-0 flex-1 gap-2">
        <Text variant="label">{READINESS_STRINGS.unavailableTitle}</Text>
        <Text variant="caption">{READINESS_STRINGS.unavailableBody}</Text>
      </Box>
    </Banner>
  );
}
