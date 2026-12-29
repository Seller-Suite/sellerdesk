import { useApiClient, type RestockLineInput } from '@repo/api-client';
import type { RestockReturnResponse } from '@repo/contracts';
import { useMutation } from '@tanstack/react-query';

import { runRestock, type OrderTarget } from '../api/orderRequests';

import { useOrderMutationGuard, type OrderMutationStart } from './orderScope';

/** Restocks inspected return lines once; the order is refetched after the server answers so the screen reflects it. */
export function useRestockReturn(target: OrderTarget) {
  const client = useApiClient();
  const guard = useOrderMutationGuard(target);

  return useMutation<
    RestockReturnResponse,
    unknown,
    readonly RestockLineInput[],
    OrderMutationStart
  >({
    mutationFn: (lines) => {
      guard.begin();
      return runRestock(client, target, lines);
    },
    retry: false,
    networkMode: 'always',
    onMutate: () => guard.begin(),
    onSettled: (_data, _error, _variables, start) => guard.finish(start),
  });
}
