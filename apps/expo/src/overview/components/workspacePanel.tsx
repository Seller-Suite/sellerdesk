import { Box, Card, Text } from '@repo/ui';

import { ROLE_LABELS } from '@/workspaceMembers/constants';

import { OVERVIEW_STRINGS } from '../constants';
import type { OverviewWorkspace } from '../types';

/** One label and value pair, read as a single phrase by assistive technology. */
function FactRow({ label, value }: { label: string; value: string }) {
  return (
    <Box
      accessibilityLabel={`${label}: ${value}`}
      accessible
      className="flex-row items-baseline justify-between gap-4"
    >
      <Text className="text-muted-foreground" variant="bodyCompact">
        {label}
      </Text>
      <Text className="shrink text-right" variant="label">
        {value}
      </Text>
    </Box>
  );
}

/** Shows the selected business's name, the caller's role and its timezone, exactly as the authorized selection carries them. */
export function WorkspacePanel({ workspace }: { workspace: OverviewWorkspace }) {
  return (
    <Card testID="overview-workspace">
      <Text accessibilityRole="header" variant="heading">
        {OVERVIEW_STRINGS.workspaceHeading}
      </Text>
      <FactRow label={OVERVIEW_STRINGS.workspaceName} value={workspace.name} />
      <FactRow label={OVERVIEW_STRINGS.workspaceRole} value={ROLE_LABELS[workspace.role]} />
      <FactRow label={OVERVIEW_STRINGS.workspaceTimezone} value={workspace.timezone} />
    </Card>
  );
}
