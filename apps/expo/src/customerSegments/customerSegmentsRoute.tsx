import type { CustomerSegmentClient } from '@repo/api-client';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo, useState } from 'react';

import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';

import { CustomerSegmentsScreen } from './customerSegmentsScreen';
import { createCustomerSegmentReader } from './reader';
import type { CustomerSegmentScope } from './types';

type Props = {
  /**
   * The staged segmentation transport, built by the integration step with the same session transport as the API
   * client. It is a prop because the Hono client the app provides does not expose a base URL or fetch.
   */
  client: CustomerSegmentClient;
};

/** Counts a client change as a new revision, so a swapped transport retires the whole visit. */
function useClientRevision<Client>(client: Client): number {
  const [binding, setBinding] = useState({ client, revision: 0 });
  const revision = binding.client === client ? binding.revision : binding.revision + 1;
  if (binding.client !== client) setBinding({ client, revision });
  return revision;
}

/**
 * Mounts the customer segments for one coherent session, transport, workspace and permission set. Nothing may be read
 * while the session is pending, refetching or errored, or the workspace selection is pending, or when the session's user
 * and id disagree or are absent; a missing session is never claimed as signed out here.
 */
export function CustomerSegmentsRoute({ client }: Props) {
  const queryClient = useQueryClient();
  const clientRevision = useClientRevision(client);
  const reader = useMemo(() => createCustomerSegmentReader(client), [client]);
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
  const scope: CustomerSegmentScope | null =
    coherent && userId && sessionId && selectedWorkspace
      ? {
          userId,
          sessionId,
          clientRevision,
          workspaceId: selectedWorkspace.id,
          permissions: selectedWorkspace.permissions,
        }
      : null;
  return (
    <CustomerSegmentsScreen
      scope={scope}
      ready={ready}
      reader={reader}
      onAccessLost={refreshAuthorization}
    />
  );
}
