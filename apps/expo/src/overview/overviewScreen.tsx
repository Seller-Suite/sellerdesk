import type { Href } from 'expo-router';
import { useRouter } from 'expo-router';
import { Box, EmptyState, Screen, Skeleton, Text } from '@repo/ui';
import { useCallback } from 'react';
import { useWindowDimensions } from 'react-native';

import { usePrivateReadVisit } from '@/providers/usePrivateReadVisit';

import { AccountPanel } from './components/accountPanel';
import { CapabilitiesPanel } from './components/capabilitiesPanel';
import { ReadinessPanel } from './components/readinessPanel';
import { ShortcutsPanel } from './components/shortcutsPanel';
import { WorkspacePanel } from './components/workspacePanel';
import { OVERVIEW_STRINGS, OVERVIEW_TWO_COLUMN_MIN_WIDTH } from './constants';
import { useOverviewReads } from './hooks/useOverviewReads';
import type { OverviewAccount, OverviewWorkspace } from './types';
import { permittedDestinations } from './utils';

export type OverviewScreenProps = {
  workspace: OverviewWorkspace;
  account: OverviewAccount;
  scopeKey: string;
  /** Whether the session and the workspace selection have settled; nothing private is read or shown before. */
  ready: boolean;
  /** Called once when the server refuses a read or reports different permissions, so the app can refresh its access. */
  onAccessLost: () => void;
};

/** The page frame: a title above the panels, which the caller arranges into one or two columns. */
function OverviewFrame({ children }: { children: React.ReactNode }) {
  return (
    <Screen testID="overview-screen">
      <Text accessibilityRole="header" variant="title">
        {OVERVIEW_STRINGS.title}
      </Text>
      {children}
    </Screen>
  );
}

/**
 * The Overview of one business: its name, timezone and the caller's role from the authorized selection, what the
 * server reports as available now, channel setup readiness for members who may manage channels, and links to the
 * existing screens the caller may open. It shows no sales or performance figures. Until the session and selection
 * settle, and once the visit is refused, no business data is shown. Two columns at tablet width and above.
 */
export function OverviewScreen({
  workspace,
  account,
  scopeKey,
  ready,
  onAccessLost,
}: OverviewScreenProps) {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const isWide = width >= OVERVIEW_TWO_COLUMN_MIN_WIDTH;
  const visit = usePrivateReadVisit(onAccessLost);
  const { capabilities, readiness, readinessAllowed, accessChanged } = useOverviewReads({
    scopeKey,
    workspaceId: workspace.id,
    permissions: workspace.permissions,
    ready,
    visit,
  });
  // Opens one of the existing screens the Overview listed.
  const navigate = useCallback((href: Href) => router.push(href), [router]);

  if (!ready) {
    return (
      <OverviewFrame>
        <Box
          accessibilityLabel={OVERVIEW_STRINGS.loading}
          accessibilityState={{ busy: true }}
          accessible
          className="gap-3"
          testID="overview-loading"
        >
          <Skeleton height="title" width="half" />
          <Skeleton height="body" width="full" />
          <Skeleton height="body" width="threeQuarters" />
        </Box>
      </OverviewFrame>
    );
  }

  if (visit.refused || accessChanged) {
    return (
      <OverviewFrame>
        <EmptyState
          description={OVERVIEW_STRINGS.refusedDescription}
          testID="overview-refused"
          title={OVERVIEW_STRINGS.refusedTitle}
        />
        <AccountPanel account={account} />
      </OverviewFrame>
    );
  }

  const workspacePanel = <WorkspacePanel workspace={workspace} />;
  const shortcutsPanel = (
    <ShortcutsPanel
      destinations={permittedDestinations(workspace.permissions)}
      onNavigate={navigate}
    />
  );
  const capabilitiesPanel = <CapabilitiesPanel state={capabilities} />;
  const readinessPanel = (
    <ReadinessPanel allowed={readinessAllowed} state={readiness} timezone={workspace.timezone} />
  );
  const accountPanel = <AccountPanel account={account} />;

  if (isWide) {
    return (
      <OverviewFrame>
        <Box className="flex-row items-start gap-6" testID="overview-layout-wide">
          <Box className="min-w-0 flex-1 gap-6">
            {workspacePanel}
            {capabilitiesPanel}
            {readinessPanel}
          </Box>
          <Box className="min-w-0 flex-1 gap-6">
            {shortcutsPanel}
            {accountPanel}
          </Box>
        </Box>
      </OverviewFrame>
    );
  }

  return (
    <OverviewFrame>
      <Box className="gap-6" testID="overview-layout-narrow">
        {workspacePanel}
        {shortcutsPanel}
        {capabilitiesPanel}
        {readinessPanel}
        {accountPanel}
      </Box>
    </OverviewFrame>
  );
}
