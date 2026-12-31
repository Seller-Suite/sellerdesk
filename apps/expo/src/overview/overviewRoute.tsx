import { useApiClient } from '@repo/api-client';
import { UserRole } from '@repo/contracts';
import { Banner, EmptyState, LoadingScreen, Screen, Text } from '@repo/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import { Platform } from 'react-native';

import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';

import { AccountPanel } from './components/accountPanel';
import { OVERVIEW_STRINGS } from './constants';
import { OverviewScreen } from './overviewScreen';
import type { OverviewAccount } from './types';
import { buildOverviewScopeKey, isPrivateOverviewAvailable } from './utils';

/**
 * Binds the Overview to the signed-in user, session, API client and the business the shell selected. The screen is
 * remounted with a new scope whenever the user, session, client, business or its permissions change, so nothing
 * read for another scope can remain; nothing is requested until the session and the selection have settled, and a
 * session that is being revalidated, errored or that names a different user counts as not settled. On a device,
 * until its connectivity is proven, no private panel is mounted at all and only the account is shown.
 */
export function OverviewRoute() {
  const { selectedWorkspace, isSelectionReady } = useWorkspaceContext();
  const { data, isPending, isRefetching, error } = authClient.useSession();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const [binding, setBinding] = useState({ client, revision: 0 });
  const revision = binding.client === client ? binding.revision : binding.revision + 1;
  if (binding.client !== client) setBinding({ client, revision });
  // A refused read means the access this app holds is stale, so the workspace list is refreshed.
  const refreshAccess = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: WORKSPACES_QUERY_KEY });
  }, [queryClient]);

  const user = data?.user;
  const session = data?.session;
  if (!user?.id || !session?.id) {
    return <LoadingScreen />;
  }
  const sessionMatchesUser = session.userId === user.id;
  const ready = !isPending && !isRefetching && !error && isSelectionReady && sessionMatchesUser;
  const account: OverviewAccount = {
    name: user.name,
    email: user.email,
    username: user.username ?? undefined,
    isAdmin: Boolean(user.emailVerified && 'role' in user && user.role === UserRole.ADMIN),
  };

  // Without proof of native connectivity nothing private is requested or drawn; only the account stays, with its current proof.
  if (!isPrivateOverviewAvailable(Platform.OS)) {
    return ready ? (
      <Screen testID="overview-native-unavailable">
        <Text accessibilityRole="header" variant="title">
          {OVERVIEW_STRINGS.title}
        </Text>
        <Banner tone="info">
          {`${OVERVIEW_STRINGS.nativeUnavailableTitle}. ${OVERVIEW_STRINGS.nativeUnavailableDescription}`}
        </Banner>
        <AccountPanel account={account} />
      </Screen>
    ) : (
      <LoadingScreen />
    );
  }

  if (!selectedWorkspace) {
    return ready ? (
      <Screen testID="overview-no-business">
        <EmptyState
          description={OVERVIEW_STRINGS.noBusinessDescription}
          title={OVERVIEW_STRINGS.noBusinessTitle}
        />
        <AccountPanel account={account} />
      </Screen>
    ) : (
      <LoadingScreen />
    );
  }

  const scopeKey = buildOverviewScopeKey({
    userId: user.id,
    sessionId: session.id,
    sessionUserId: session.userId,
    clientRevision: revision,
    workspaceId: selectedWorkspace.id,
    permissions: selectedWorkspace.permissions,
  });
  return (
    <OverviewScreen
      account={account}
      key={scopeKey}
      onAccessLost={refreshAccess}
      ready={ready}
      scopeKey={scopeKey}
      workspace={selectedWorkspace}
    />
  );
}
