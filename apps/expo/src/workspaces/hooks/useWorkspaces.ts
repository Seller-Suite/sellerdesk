import { listWorkspaces, useApiClient } from '@repo/api-client';
import { useQuery } from '@tanstack/react-query';

import { WORKSPACES_QUERY_KEY } from '../constants';

// Loads the workspaces the signed-in user belongs to; the key includes the user so one person's answer is never reused for another.
export function useWorkspaces({ enabled, userId }: { enabled: boolean; userId?: string }) {
  const client = useApiClient();

  return useQuery({
    queryKey: [...WORKSPACES_QUERY_KEY, userId],
    queryFn: ({ signal }) => listWorkspaces(client, { signal }),
    enabled,
  });
}
