import { useApiClient } from '@repo/api-client';
import type { PublicOrder } from '@repo/contracts';
import { useMutation } from '@tanstack/react-query';

import { runOrderStep, type OrderStepRequest, type OrderTarget } from '../api/orderRequests';

import { useOrderMutationGuard, type OrderMutationStart } from './orderScope';
import { useOrderDirectoryOpening } from './ledgerRecovery';
import { isAccessLostError } from '../utils';

/**
 * Runs an order step with no automatic retry. The order is refetched once the server has answered,
 * success or refusal, so the screen shows only what the server confirmed, never a guessed state. Nothing is sent
 * for an incomplete or no longer current scope, and an answer that arrives after the scope changed touches no cache.
 */
export function useOrderStep(target: OrderTarget) {
  const client = useApiClient();
  const guard = useOrderMutationGuard(target);
  const opening = useOrderDirectoryOpening();

  return useMutation<PublicOrder, unknown, OrderStepRequest, OrderMutationStart>({
    mutationFn: async (request) => {
      guard.begin();
      try {
        return await runOrderStep(client, target, request);
      } catch (error) {
        if (opening && isAccessLostError(error)) opening.reportRefusal(target, error);
        throw error;
      }
    },
    retry: false,
    networkMode: 'always',
    onMutate: () => guard.begin(),
    onSettled: (_data, _error, _variables, start) => guard.finish(start),
  });
}
