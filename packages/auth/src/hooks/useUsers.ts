import { ApiError, toApiError, useApiClient } from '@repo/api-client';
import { useQuery } from '@tanstack/react-query';

import { ADMIN_USERS_QUERY_KEY } from '../constants';

/** Loads one page of users for the current administrator. */
export function useUsers(adminId: string, page: number) {
  const client = useApiClient();

  return useQuery({
    queryKey: [...ADMIN_USERS_QUERY_KEY, adminId, page],
    staleTime: 0,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const response = await client.api.auth.admin.users.$get(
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
