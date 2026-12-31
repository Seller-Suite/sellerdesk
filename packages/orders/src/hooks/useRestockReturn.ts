import { useApiClient, type RestockLineInput } from '@repo/api-client';
import type { RestockReturnResponse, ReturnPositionResponse } from '@repo/contracts';
import { onlineManager, useMutation, useQueryClient } from '@tanstack/react-query';

import { runRestock, type OrderTarget } from '../api/orderRequests';
import { RestockPreconditionError, type RestockPreconditionReason } from '../utils';

import { returnPositionQueryKey } from './orderQueryKeys';
import { useOrderMutationGuard, type OrderMutationStart } from './orderScope';

/** What the owner of the restock vouches for at the moment of sending; every part is read live, never from a render. */
export type RestockGuard = {
  /** True only while the owner is mounted, the position visit is unrefused and in scope, and the reviewed restock is still the one the seller confirmed. */
  isLive: () => boolean;
  /** The position the owner verified afresh for this confirmation, or null when none was verified. */
  verifiedPosition: () => ReturnPositionResponse | null;
  /** Checks the lines about to be sent against the verified position, the permission and the reviewed lines. */
  check: (
    lines: readonly RestockLineInput[],
    position: ReturnPositionResponse
  ) => RestockPreconditionReason | null;
};

/**
 * Restocks inspected return lines once; the order is refetched after the server answers so the screen reflects
 * it. The request goes out only when, at that moment, the guard is live and the position query is settled
 * successfully (idle, not paused, no error) holding exactly the position the owner verified afresh, and the
 * device is online. It never queues for later: offline it is refused at once and, since the mutation does not
 * wait for a connection, nothing replays when the connection returns. It is never retried.
 */
export function useRestockReturn(target: OrderTarget, restockGuard: RestockGuard) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const guard = useOrderMutationGuard(target);

  return useMutation<
    RestockReturnResponse,
    unknown,
    readonly RestockLineInput[],
    OrderMutationStart
  >({
    mutationFn: (lines) => {
      guard.begin();
      // The last synchronous check before the request: anything that no longer matches is never sent.
      if (!restockGuard.isLive()) throw new RestockPreconditionError('retired');
      // Offline sends nothing: nothing is queued, so nothing can dispatch later without a fresh deliberate confirmation.
      if (!onlineManager.isOnline()) throw new RestockPreconditionError('offline');
      const state = queryClient.getQueryState<ReturnPositionResponse>(
        returnPositionQueryKey(target)
      );
      const verified = restockGuard.verifiedPosition();
      if (
        !verified ||
        !state ||
        state.status !== 'success' ||
        state.fetchStatus !== 'idle' ||
        state.error ||
        state.data !== verified
      ) {
        throw new RestockPreconditionError('stale');
      }
      const refusal = restockGuard.check(lines, verified);
      if (refusal) throw new RestockPreconditionError(refusal);
      return runRestock(client, target, lines);
    },
    retry: false,
    networkMode: 'always',
    onMutate: () => guard.begin(),
    onSettled: (_data, _error, _variables, start) => guard.finish(start),
  });
}

/** The restock mutation as its owner holds it: the sending hook's result, shared with the form and the outcome. */
export type RestockMutation = ReturnType<typeof useRestockReturn>;
