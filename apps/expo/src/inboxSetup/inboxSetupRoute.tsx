import { useApiClient } from '@repo/api-client';
import { InboxSetupHost } from '@repo/inbox-readiness';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';

/**
 * Read-only inbox setup readiness for the selected workspace. It only gathers the session, the settled
 * workspace selection and the API client, and hands them to the host that binds the visit. It owns no
 * data and calls nothing itself, and no URL carries the workspace.
 */
export function InboxSetupRoute() {
  const session = authClient.useSession();
  const selection = useWorkspaceContext();
  const client = useApiClient();
  const queryClient = useQueryClient();
  // A refusal means the access this app holds is stale, so refresh the workspace list once.
  const refreshAccess = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: WORKSPACES_QUERY_KEY });
  }, [queryClient]);
  return (
    <InboxSetupHost
      client={client}
      onAccessLost={refreshAccess}
      selection={selection}
      session={session}
    />
  );
}
