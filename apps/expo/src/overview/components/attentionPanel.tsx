import type { ReceiptHealth } from '@repo/contracts';
import { Banner, Box, Card, Text } from '@repo/ui';

import { OVERVIEW_STRINGS, READINESS_CHECK_LABELS, READINESS_STATE_LABELS } from '../constants';
import type { OverviewReadState } from '../types';
import { formatCheckedAt } from '../utils';
import { PanelLoading } from './panelStatus';

type AttentionPanelProps = {
  allowed: boolean;
  state: OverviewReadState<ReceiptHealth>;
  timezone: string;
};

/** A bounded, source-backed attention list: the very same current channel check snapshot already
 * read for Overview. Do not turn unavailable, unchecked or stale data into empty business queues,
 * infer a stock or payment problem from a capability flag, or request a second copy of the snapshot. */
export function AttentionPanel({ allowed, state, timezone }: AttentionPanelProps) {
  let body;
  if (!allowed) {
    body = <Text variant="bodyCompact">{OVERVIEW_STRINGS.attentionMissingPermission}</Text>;
  } else if (state.kind === 'loading') {
    body = <PanelLoading label={OVERVIEW_STRINGS.attentionLoading} />;
  } else if (state.kind === 'offline') {
    body = <Banner tone="info">{OVERVIEW_STRINGS.attentionOffline}</Banner>;
  } else if (state.kind === 'unavailable') {
    body = <Banner tone="info">{OVERVIEW_STRINGS.readinessUnverified}</Banner>;
  } else if (state.kind === 'error') {
    body = <Banner tone="error">{OVERVIEW_STRINGS.attentionUnavailable}</Banner>;
  } else {
    const { data } = state;
    const flags = data.checks.filter((check) => check.state === 'attention');
    const hasUnchecked = data.checks.some((check) => check.state === 'not_checked');
    body = (
      <>
        {flags.length === 0 ? (
          <Text variant="bodyCompact" testID="overview-attention-empty">
            {OVERVIEW_STRINGS.attentionEmpty}
          </Text>
        ) : (
          flags.map((check) => (
            <Box
              className="flex-row items-start justify-between gap-3"
              key={check.key}
              testID={`overview-attention-${check.key}`}
            >
              <Box className="min-w-0 flex-1 gap-1">
                <Text variant="label">{READINESS_CHECK_LABELS[check.key]}</Text>
                <Text className="text-muted-foreground" variant="caption">
                  {OVERVIEW_STRINGS.attentionSource}
                </Text>
              </Box>
              <Text className="text-destructive" variant="bodyCompact">
                {READINESS_STATE_LABELS.attention}
              </Text>
            </Box>
          ))
        )}
        {hasUnchecked ? (
          <Text className="text-muted-foreground" variant="caption">
            {OVERVIEW_STRINGS.attentionUnchecked}
          </Text>
        ) : null}
        <Text className="text-muted-foreground" variant="caption">
          {`${OVERVIEW_STRINGS.attentionCheckedAt} ${formatCheckedAt(data.generatedAt, timezone)}`}
        </Text>
      </>
    );
  }
  return (
    <Card testID="overview-attention">
      <Text accessibilityRole="header" variant="heading">
        {OVERVIEW_STRINGS.attentionHeading}
      </Text>
      <Text className="text-muted-foreground" variant="bodyCompact">
        {OVERVIEW_STRINGS.attentionScope}
      </Text>
      {body}
    </Card>
  );
}
