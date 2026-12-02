import { toApiError, useApiClient } from '@repo/api-client';
import type { CreateUserInput, UserDto } from '@repo/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import { usersQueryKey } from '../constants';

export function useCreateUser() {
  const client = useApiClient();
  const queryClient = useQueryClient();

  return useMutation<UserDto, Error, CreateUserInput>({
    mutationFn: async (input) => {
      const response = await client.auth.$post({ json: input });

      if (response.status === 201) {
        return response.json();
      }

      throw await toApiError(response);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: usersQueryKey }),
  });
}
