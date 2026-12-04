import { useSyncExternalStore } from 'react';

import { isAccountReadyHeld, subscribeToAccountReadyHold } from '../accountReadyHold';

/** Reports whether the account-ready hold is active and re-renders the caller when it changes. */
export function useAccountReadyHold(): boolean {
  return useSyncExternalStore(subscribeToAccountReadyHold, isAccountReadyHeld, isAccountReadyHeld);
}
