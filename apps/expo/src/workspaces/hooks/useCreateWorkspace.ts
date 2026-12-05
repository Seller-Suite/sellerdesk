import { createIdempotentRequestKeys, createWorkspace, useApiClient } from '@repo/api-client';
import type { CreateWorkspaceRequest } from '@repo/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useState } from 'react';

import { WORKSPACES_QUERY_KEY } from '../constants';
import { shouldRetryCreateWorkspace } from '../utils';

type CreateWorkspaceSubmission = {
  input: CreateWorkspaceRequest;
  idempotencyKey: string;
};

/**
 * Creates a workspace with one idempotency key per submission. The key is fixed when the form is
 * submitted and travels with the mutation variables, so every automatic retry reuses it even if another
 * submission has started since. A manual retry of the same form reuses it too, until the create succeeds.
 */
export function useCreateWorkspace() {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const [requestKeys] = useState(createIdempotentRequestKeys);

  const mutation = useMutation({
    mutationFn: ({ input, idempotencyKey }: CreateWorkspaceSubmission) =>
      createWorkspace(client, input, { idempotencyKey }),
    retry: shouldRetryCreateWorkspace,
    onSuccess: async (_outcome, { input, idempotencyKey }) => {
      requestKeys.release(input, idempotencyKey);
      await queryClient.invalidateQueries({ queryKey: WORKSPACES_QUERY_KEY });
    },
  });
  const { mutate, mutateAsync } = mutation;

  /** Starts a create for this form, fixing its idempotency key before the first attempt. */
  const submitCreateWorkspace = useCallback(
    (input: CreateWorkspaceRequest, options?: Parameters<typeof mutate>[1]) =>
      mutate({ input, idempotencyKey: requestKeys.keyFor(input) }, options),
    [mutate, requestKeys]
  );

  /** Same as submitCreateWorkspace, but returns a promise of the outcome. */
  const submitCreateWorkspaceAsync = useCallback(
    (input: CreateWorkspaceRequest, options?: Parameters<typeof mutateAsync>[1]) =>
      mutateAsync({ input, idempotencyKey: requestKeys.keyFor(input) }, options),
    [mutateAsync, requestKeys]
  );

  return { ...mutation, mutate: submitCreateWorkspace, mutateAsync: submitCreateWorkspaceAsync };
}
