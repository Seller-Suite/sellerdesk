import { useApiClient } from '@repo/api-client';
import { EmptyState, LoadingScreen, Screen } from '@repo/ui';
import { useState } from 'react';

import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';

import { MEMBERS_COPY, MEMBERS_VIEW_PERMISSION } from './constants';
import { MembersScreen } from './membersScreen';

/**
 * Shows the team of the workspace the shell selected for the signed-in user. The screen is remounted with a
 * new scope whenever the user, session, API client, workspace or permissions change, so no roster, dialog or
 * notice from another scope can remain; nothing is requested until the session and selection have settled.
 */
export function MembersRouteScreen() {
  const { selectedWorkspace, isSelectionReady } = useWorkspaceContext();
  const { data, isPending, isRefetching, error } = authClient.useSession();
  const client = useApiClient();
  const [binding, setBinding] = useState({ client, revision: 0 });
  const revision = binding.client === client ? binding.revision : binding.revision + 1;
  if (binding.client !== client) setBinding({ client, revision });
  // The session must belong to the very user it reports; any mismatch is treated as not settled.
  const sessionMatchesUser =
    Boolean(data?.session.userId) && data?.session.userId === data?.user.id;
  // A session being revalidated is not settled either: nothing private stays shown or actionable meanwhile.
  const ready = !isPending && !isRefetching && !error && isSelectionReady && sessionMatchesUser;

  if (!data?.user.id || !data.session?.id || !selectedWorkspace) {
    return <LoadingScreen />;
  }
  const { id: workspaceId, permissions } = selectedWorkspace;
  if (!permissions.includes(MEMBERS_VIEW_PERMISSION)) {
    return ready ? (
      <Screen>
        <EmptyState description={MEMBERS_COPY.deniedDescription} title={MEMBERS_COPY.deniedTitle} />
      </Screen>
    ) : (
      <LoadingScreen />
    );
  }
  const scopeKey = JSON.stringify([
    data.user.id,
    data.session.id,
    data.session.userId,
    revision,
    workspaceId,
    [...permissions].sort(),
  ]);
  return (
    <MembersScreen key={scopeKey} ready={ready} scopeKey={scopeKey} workspaceId={workspaceId} />
  );
}
