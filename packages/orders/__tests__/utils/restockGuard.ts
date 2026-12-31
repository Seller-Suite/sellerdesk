import type { ReturnPositionResponse } from '@repo/contracts';
import type { QueryClient } from '@tanstack/react-query';

import type { RestockGuard } from '../../src/hooks/useRestockReturn';
import { returnPositionQueryKey } from '../../src/hooks/orderQueryKeys';
import type { OrderTarget } from '../../src/api/orderRequests';

/** A guard that never vouches for anything, for components whose form is tested without sending. */
export const NEVER_SENDS_GUARD: RestockGuard = {
  isLive: () => false,
  verifiedPosition: () => null,
  check: () => 'retired',
};

/**
 * Seeds the cache with a settled position and returns a guard that vouches for exactly that cached object, so a
 * hook test can send a restock the way the record would after a fresh proof. `live` can be switched off to
 * simulate a retired owner.
 */
export function seedVerifiedGuard(
  queryClient: QueryClient,
  target: OrderTarget,
  position: ReturnPositionResponse
): { guard: RestockGuard; state: { live: boolean } } {
  const key = returnPositionQueryKey(target);
  // Nothing observes the seeded query, so keep it from being collected before the test reads it.
  queryClient.setQueryDefaults(key, { gcTime: Infinity });
  queryClient.setQueryData(key, position);
  const state = { live: true };
  return {
    state,
    guard: {
      isLive: () => state.live,
      verifiedPosition: () => queryClient.getQueryData<ReturnPositionResponse>(key) ?? null,
      check: () => null,
    },
  };
}
