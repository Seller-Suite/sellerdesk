import { useApiClient } from '@repo/api-client';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo, useState } from 'react';

import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';

import { CustomerDirectoryScreen } from './customerDirectoryScreen';
import { createCustomerDirectoryReader } from './reader';
import type { CustomerDirectoryScope } from './types';

/** Counts a client change as a new revision, so a swapped API client retires the whole visit. */
function useClientRevision<Client>(client: Client): number {
  const [binding, setBinding] = useState({ client, revision: 0 });
  const revision = binding.client === client ? binding.revision : binding.revision + 1;
  if (binding.client !== client) setBinding({ client, revision });
  return revision;
}

/**
 * Mounts the customer directory for one coherent session, client, workspace and permission set. Nothing may be read
 * while the session is pending, refetching or errored, or the workspace selection is pending, or when the session's user and id disagree or
 * are absent; a missing session is never claimed as signed out here.
 */
export function CustomerDirectoryRoute() {
  const queryClient = useQueryClient();
  const client = useApiClient();
  const clientRevision = useClientRevision(client);
  const reader = useMemo(() => createCustomerDirectoryReader(client), [client]);
  const { selectedWorkspace, isSelectionReady } = useWorkspaceContext();
  const { data, isPending, isRefetching, error } = authClient.useSession();
  const userId = data?.user?.id;
  const sessionId = data?.session?.id;
  const sessionUserId = data?.session?.userId;
  const coherent = Boolean(userId) && Boolean(sessionId) && sessionUserId === userId;
  const ready = !isPending && !isRefetching && !error && isSelectionReady && coherent;
  const refreshAuthorization = useCallback(
    () => void queryClient.invalidateQueries({ queryKey: WORKSPACES_QUERY_KEY }),
    [queryClient]
  );
  const scope: CustomerDirectoryScope | null =
    coherent && userId && sessionId && sessionUserId && selectedWorkspace
      ? {
          userId,
          sessionId,
          sessionUserId,
          clientRevision,
          workspaceId: selectedWorkspace.id,
          permissions: selectedWorkspace.permissions,
        }
      : null;
  return (
    <CustomerDirectoryScreen
      scope={scope}
      ready={ready}
      reader={reader}
      onAccessLost={refreshAuthorization}
    />
  );
}
