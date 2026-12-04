// While held, the auth stack stays reachable even though the session is verified, so the Account ready screen can show.
let isHeld = false;
const listeners = new Set<() => void>();

// Tells every subscriber that the hold changed.
function notifyListeners(): void {
  listeners.forEach((listener) => listener());
}

/** Keeps the auth stack open after verification so the Account ready screen is not redirected away. */
export function holdAccountReady(): void {
  if (isHeld) return;

  isHeld = true;
  notifyListeners();
}

/** Ends the hold so verified users can reach the workspace; called on Continue or when verification fails. */
export function releaseAccountReadyHold(): void {
  if (!isHeld) return;

  isHeld = false;
  notifyListeners();
}

/** Reports whether the account-ready hold is active. */
export function isAccountReadyHeld(): boolean {
  return isHeld;
}

/** Subscribes to hold changes and returns the unsubscribe function, in the shape useSyncExternalStore expects. */
export function subscribeToAccountReadyHold(listener: () => void): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}
