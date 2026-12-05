import { createIdempotentRequestKeys, createWorkspace, useApiClient } from '@repo/api-client';
import type { CreateWorkspaceRequest } from '@repo/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { WORKSPACES_QUERY_KEY } from '../constants';
import { shouldRetryCreateWorkspace } from '../utils';

/**
 * Creates a workspace with one idempotency key per submission. A retry of the same form, whether by the
 * user or automatically after a network failure, reuses the key and cannot create a second workspace.
 */
export function useCreateWorkspace() {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const [requestKeys] = useState(createIdempotentRequestKeys);

  return useMutation({
    mutationFn: (input: CreateWorkspaceRequest) =>
      createWorkspace(client, input, { idempotencyKey: requestKeys.keyFor(input) }),
    retry: shouldRetryCreateWorkspace,
    onSuccess: async () => {
      requestKeys.reset();
      await queryClient.invalidateQueries({ queryKey: WORKSPACES_QUERY_KEY });
    },
  });
}
