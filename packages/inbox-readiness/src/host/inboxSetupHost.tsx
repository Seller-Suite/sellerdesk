import { getReceiptHealth } from '@repo/api-client';
import { Screen } from '@repo/ui';
import { useCallback, useState } from 'react';

import { ReadinessLoading } from '../components/readinessStates';
import { InboxReadinessScreen } from '../screens/inboxReadinessScreen';
import type { InboxSetupHostProps } from './types';
import { isReadinessSessionCoherent } from './utils';

/**
 * Binds the readiness screen to the signed-in user, session, API client, selected workspace and role.
 * Nothing is read until the session is coherent and the workspace selection has settled. Any change of
 * user, session, client, workspace, role or permissions starts a new visit, so what an earlier one read
 * or asked for can never show up or act here. The server decides who may read; this only avoids asking.
 */
export function InboxSetupHost({ session, selection, client, onAccessLost }: InboxSetupHostProps) {
  const { selectedWorkspace, isSelectionReady } = selection;
  // A replaced API client is a new identity, so it bumps the revision and restarts the visit.
  const [binding, setBinding] = useState({ client, revision: 0 });
  const revision = binding.client === client ? binding.revision : binding.revision + 1;
  if (binding.client !== client) setBinding({ client, revision });

  const workspaceId = selectedWorkspace?.id;
  // Bound to the client and workspace, so the screen always calls the loader of its own scope.
  const load = useCallback(
    (signal?: AbortSignal) =>
      getReceiptHealth(client, { workspaceId: workspaceId ?? '' }, { signal }),
    [client, workspaceId]
  );

  const userId = session.data?.user.id;
  const sessionId = session.data?.session?.id;
  if (!userId || !sessionId || !selectedWorkspace) {
    return (
      <Screen testID="inbox-readiness-host-loading">
        <ReadinessLoading />
      </Screen>
    );
  }
  return (
    <InboxReadinessScreen
      load={load}
      onAccessLost={onAccessLost}
      ready={isReadinessSessionCoherent(session) && isSelectionReady}
      scope={{
        userId,
        sessionId,
        clientRevision: revision,
        workspaceId: selectedWorkspace.id,
        role: selectedWorkspace.role,
        permissions: selectedWorkspace.permissions,
      }}
    />
  );
}
