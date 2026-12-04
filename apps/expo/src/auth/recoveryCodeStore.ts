import { RECOVERY_CODE_LIFETIME_MS } from './constants';
import type { PendingRecovery } from './types';

// The verified recovery code lives only in module memory: it is never persisted or placed in a URL, and a reload clears it.
let pendingRecovery: PendingRecovery | undefined;

/** Stores the verified recovery code for the reset step, replacing any earlier one. */
export function setPendingRecovery(email: string, code: string, now: number = Date.now()): void {
  pendingRecovery = { email, code, storedAt: now };
}

/** Returns the pending recovery while it is inside its lifetime; an expired one is cleared and yields undefined. */
export function getPendingRecovery(now: number = Date.now()): PendingRecovery | undefined {
  if (pendingRecovery && now - pendingRecovery.storedAt >= RECOVERY_CODE_LIFETIME_MS) {
    pendingRecovery = undefined;
  }

  return pendingRecovery;
}

/** Forgets the pending recovery code once it is used, abandoned or expired. */
export function clearPendingRecovery(): void {
  pendingRecovery = undefined;
}
