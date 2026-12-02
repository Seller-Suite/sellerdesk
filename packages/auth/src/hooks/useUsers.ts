import { toApiError, useApiClient } from '@repo/api-client';
import type { UserDto } from '@repo/contracts';
import { useQuery } from '@tanstack/react-query';

import { usersQueryKey } from '../constants';

export function useUsers() {
  const client = useApiClient();

  return useQuery<UserDto[], Error>({
    queryKey: usersQueryKey,
    queryFn: async () => {
      const response = await client.auth.$get();

      if (!response.ok) {
        throw await toApiError(response);
      }

      const body = await response.json();

      return body.users;
    },
  });
}
