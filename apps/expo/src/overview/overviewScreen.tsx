import type { Href } from 'expo-router';
import { useRouter } from 'expo-router';
import type { ReceiptHealth, WorkspaceWriteCapabilities } from '@repo/contracts';
import { Box, EmptyState, Screen, Skeleton, Text } from '@repo/ui';
import { useCallback } from 'react';
import { useWindowDimensions } from 'react-native';

import { AccountPanel } from './components/accountPanel';
import { AttentionPanel } from './components/attentionPanel';
import { CapabilitiesPanel } from './components/capabilitiesPanel';
import { ReadinessPanel } from './components/readinessPanel';
import { ShortcutsPanel } from './components/shortcutsPanel';
import { WorkspacePanel } from './components/workspacePanel';
import { OVERVIEW_STRINGS, OVERVIEW_TWO_COLUMN_MIN_WIDTH } from './constants';
import type { OverviewAccount, OverviewReadState, OverviewWorkspace } from './types';
import { permittedDestinations } from './utils';

export type OverviewScreenProps = {
  workspace: OverviewWorkspace;
  account: OverviewAccount;
  ready: boolean;
  refused: boolean;
  actorCurrent: boolean;
  capabilities: OverviewReadState<WorkspaceWriteCapabilities>;
  readiness: OverviewReadState<ReceiptHealth>;
  readinessAllowed: boolean;
  isNavigationCurrent: () => boolean;
};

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

/** Presentation only. The actual route supplies the current root/member/read proof. */
export function OverviewScreen({
  workspace,
  account,
  ready,
  refused,
  actorCurrent,
  capabilities,
  readiness,
  readinessAllowed,
  isNavigationCurrent,
}: OverviewScreenProps) {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const isWide = width >= OVERVIEW_TWO_COLUMN_MIN_WIDTH;
  const navigate = useCallback(
    (href: Href) => {
      if (isNavigationCurrent()) router.push(href);
    },
    [router, isNavigationCurrent]
  );

  if (!ready)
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

  if (refused)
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

  const workspacePanel = actorCurrent ? <WorkspacePanel workspace={workspace} /> : null;
  const shortcutsPanel = actorCurrent ? (
    <ShortcutsPanel
      destinations={permittedDestinations(workspace.permissions)}
      onNavigate={navigate}
    />
  ) : null;
  const capabilitiesPanel = <CapabilitiesPanel state={capabilities} />;
  const readinessPanel = (
    <ReadinessPanel allowed={readinessAllowed} state={readiness} timezone={workspace.timezone} />
  );
  const attentionPanel = (
    <AttentionPanel allowed={readinessAllowed} state={readiness} timezone={workspace.timezone} />
  );
  const accountPanel = <AccountPanel account={account} />;
  return (
    <OverviewFrame>
      {isWide ? (
        <Box className="flex-row items-start gap-6" testID="overview-layout-wide">
          <Box className="min-w-0 flex-1 gap-6">
            {workspacePanel}
            {attentionPanel}
            {capabilitiesPanel}
            {readinessPanel}
          </Box>
          <Box className="min-w-0 flex-1 gap-6">
            {shortcutsPanel}
            {accountPanel}
          </Box>
        </Box>
      ) : (
        <Box className="gap-6" testID="overview-layout-narrow">
          {workspacePanel}
          {attentionPanel}
          {shortcutsPanel}
          {capabilitiesPanel}
          {readinessPanel}
          {accountPanel}
        </Box>
      )}
    </OverviewFrame>
  );
}
