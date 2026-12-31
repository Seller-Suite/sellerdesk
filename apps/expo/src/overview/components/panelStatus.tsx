import { Banner, Box, Button, Skeleton } from '@repo/ui';

import { OVERVIEW_STRINGS } from '../constants';

/** Placeholder lines for a panel whose read is still running; the whole block is announced once as busy. */
export function PanelLoading({ label }: { label: string }) {
  return (
    <Box
      accessibilityLabel={label}
      accessibilityState={{ busy: true }}
      accessible
      className="gap-2"
    >
      <Skeleton height="body" width="full" />
      <Skeleton height="body" width="full" />
    </Box>
  );
}

/** Says a read failed and offers one retry; the retry only repeats this panel's own read. */
export function PanelError({ subject, onRetry }: { subject: string; onRetry: () => void }) {
  return (
    <Box className="gap-3">
      <Banner tone="error">{`${subject}: ${OVERVIEW_STRINGS.loadFailedTitle}`}</Banner>
      <Button
        accessibilityLabel={`${OVERVIEW_STRINGS.retry}: ${subject}`}
        label={OVERVIEW_STRINGS.retry}
        onPress={onRetry}
        size="sm"
        variant="secondary"
      />
    </Box>
  );
}

/** Says the device is offline; no earlier answer is shown meanwhile and there is nothing to retry until it is back. */
export function PanelOffline() {
  return <Banner tone="info">{OVERVIEW_STRINGS.offline}</Banner>;
}
