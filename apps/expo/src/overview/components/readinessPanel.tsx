import type { ReceiptHealth } from '@repo/contracts';
import { Banner, Box, Card, Text } from '@repo/ui';

import { OVERVIEW_STRINGS, READINESS_CHECK_LABELS, READINESS_STATE_LABELS } from '../constants';
import type { OverviewReadState } from '../types';
import { describeReadinessVerdict, formatCheckedAt } from '../utils';
import { PanelError, PanelLoading, PanelOffline } from './panelStatus';

type ReadinessPanelProps = {
  /** Whether this member may ask for readiness; without it nothing is requested and only a note shows. */
  allowed: boolean;
  state: OverviewReadState<ReceiptHealth>;
  timezone: string;
};

/** Shows the channel setup readiness snapshot, or a note when the member's role does not include it. The verdict never claims Meta is verified unless the server says so. */
export function ReadinessPanel({ allowed, state, timezone }: ReadinessPanelProps) {
  let body;
  if (!allowed) {
    body = (
      <Text className="text-muted-foreground" variant="bodyCompact">
        {OVERVIEW_STRINGS.readinessNotPermitted}
      </Text>
    );
  } else if (state.kind === 'data') {
    const { data } = state;
    const tone =
      data.overall === 'attention' ? 'error' : data.overall === 'ready' ? 'success' : 'info';
    body = (
      <>
        <Banner testID="overview-readiness-verdict" tone={tone}>
          {describeReadinessVerdict(data.overall)}
        </Banner>
        {data.checks.map((check) => {
          const label = READINESS_CHECK_LABELS[check.key];
          const state = READINESS_STATE_LABELS[check.state];
          return (
            <Box
              accessibilityLabel={`${label}: ${state}`}
              accessible
              className="flex-row items-center justify-between gap-4"
              key={check.key}
              testID={`overview-check-${check.key}`}
            >
              <Text className="shrink" variant="body">
                {label}
              </Text>
              <Text
                className={
                  check.state === 'attention' ? 'text-destructive' : 'text-muted-foreground'
                }
                variant="label"
              >
                {state}
              </Text>
            </Box>
          );
        })}
        <Box
          accessibilityLabel={`${OVERVIEW_STRINGS.readinessChannels}: ${data.channels.total}`}
          accessible
          className="flex-row items-center justify-between gap-4"
        >
          <Text className="text-muted-foreground" variant="bodyCompact">
            {OVERVIEW_STRINGS.readinessChannels}
          </Text>
          <Text variant="label">{String(data.channels.total)}</Text>
        </Box>
        <Text className="text-muted-foreground" variant="caption">
          {`${OVERVIEW_STRINGS.readinessReadAt} ${formatCheckedAt(data.generatedAt, timezone)}`}
        </Text>
      </>
    );
  } else if (state.kind === 'unavailable') {
    body = <Banner tone="info">{OVERVIEW_STRINGS.readinessUnverified}</Banner>;
  } else if (state.kind === 'error') {
    body = <PanelError onRetry={state.retry} subject={OVERVIEW_STRINGS.readinessHeading} />;
  } else if (state.kind === 'offline') {
    body = <PanelOffline />;
  } else {
    body = <PanelLoading label={OVERVIEW_STRINGS.loading} />;
  }

  return (
    <Card testID="overview-readiness">
      <Text accessibilityRole="header" variant="heading">
        {OVERVIEW_STRINGS.readinessHeading}
      </Text>
      {body}
    </Card>
  );
}
