import { useApiClient } from '@repo/api-client';
import {
  InboxSetupHost,
  type ReadinessMemberAuthority,
  type ReadinessActorSnapshotReader,
} from '@repo/inbox-readiness';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';

import { useBrowserConnection } from './useIsOnline';

/**
 * Read-only inbox setup readiness for the selected workspace. It only gathers the session, the settled
 * workspace selection, the online state and the API client, and hands them to the host that binds the visit. It owns no
 * data and calls nothing itself, and no URL carries the workspace.
 */
export function InboxSetupRoute({
  memberAuthority,
  reader,
}: {
  memberAuthority: ReadinessMemberAuthority;
  reader: ReadinessActorSnapshotReader | null;
}) {
  const session = authClient.useSession();
  const selection = useWorkspaceContext();
  const client = useApiClient();
  const connection = useBrowserConnection();
  const queryClient = useQueryClient();
  // A refusal means the access this app holds is stale, so refresh the workspace list once.
  const refreshAccess = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: WORKSPACES_QUERY_KEY });
  }, [queryClient]);
  return (
    <InboxSetupHost
      client={client}
      isOnline={connection.online}
      connectionEpoch={connection.epoch}
      isOnlineNow={connection.isCurrent}
      reader={reader}
      memberAuthority={memberAuthority}
      onAccessLost={refreshAccess}
      selection={selection}
      session={session}
    />
  );
}
