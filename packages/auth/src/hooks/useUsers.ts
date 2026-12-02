import { ApiError, toApiError, useApiClient } from '@repo/api-client';
import { useQuery } from '@tanstack/react-query';

import { adminUsersQueryKey } from '../constants';

export function useUsers(adminId: string, page: number) {
  const client = useApiClient();

  return useQuery({
    queryKey: [...adminUsersQueryKey, adminId, page],
    staleTime: 0,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const response = await client.api.admin.users.$get(
        { query: { page: String(page) } },
        { init: { signal } }
      );
      if (!response.ok) {
        throw await toApiError(response);
      }
      return response.json();
    },
    retry: (failures, error) => !(error instanceof ApiError && error.status < 500) && failures < 2,
  });
}
