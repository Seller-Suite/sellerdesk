import type { WorkspaceWriteCapabilities } from '@repo/contracts';
import { Box, Card, Text } from '@repo/ui';

import { OVERVIEW_STRINGS } from '../constants';
import type { OverviewReadState } from '../types';
import { capabilityRows } from '../utils';
import { PanelError, PanelLoading, PanelOffline } from './panelStatus';

/** Shows what the server reports as available in this business right now: the rows only for a current, settled, online read; otherwise loading, offline or a failed read with its guarded retry. */
export function CapabilitiesPanel({
  state,
}: {
  state: OverviewReadState<WorkspaceWriteCapabilities>;
}) {
  let body;
  if (state.kind === 'data') {
    const { data } = state;
    body = (
      <>
        {capabilityRows(data).map((row) => {
          const state = row.available ? OVERVIEW_STRINGS.available : OVERVIEW_STRINGS.unavailable;
          return (
            <Box
              accessibilityLabel={`${row.label}: ${state}`}
              accessible
              className="flex-row items-center justify-between gap-4"
              key={row.key}
              testID={`overview-capability-${row.key}`}
            >
              <Text variant="body">{row.label}</Text>
              <Text
                className={row.available ? 'text-success' : 'text-muted-foreground'}
                variant="label"
              >
                {state}
              </Text>
            </Box>
          );
        })}
        <Box
          accessibilityLabel={`${OVERVIEW_STRINGS.capabilitiesCurrency}: ${data.currency ?? OVERVIEW_STRINGS.capabilitiesCurrencyMissing}`}
          accessible
          className="flex-row items-center justify-between gap-4"
        >
          <Text className="text-muted-foreground" variant="bodyCompact">
            {OVERVIEW_STRINGS.capabilitiesCurrency}
          </Text>
          <Text variant="label">
            {data.currency ?? OVERVIEW_STRINGS.capabilitiesCurrencyMissing}
          </Text>
        </Box>
        <Text className="text-muted-foreground" variant="caption">
          {OVERVIEW_STRINGS.capabilitiesNote}
        </Text>
      </>
    );
  } else if (state.kind === 'error') {
    body = <PanelError onRetry={state.retry} subject={OVERVIEW_STRINGS.capabilitiesHeading} />;
  } else if (state.kind === 'offline') {
    body = <PanelOffline />;
  } else {
    body = <PanelLoading label={OVERVIEW_STRINGS.loading} />;
  }

  return (
    <Card testID="overview-capabilities">
      <Text accessibilityRole="header" variant="heading">
        {OVERVIEW_STRINGS.capabilitiesHeading}
      </Text>
      {body}
    </Card>
  );
}
