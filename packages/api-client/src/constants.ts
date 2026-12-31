/** Longest time a 401 waits for the session re-check before returning the original response. */
export const SESSION_RECHECK_TIMEOUT_MS = 5000;

/** Statuses of a connect attempt that can still change, so a waiting screen keeps polling (docs/unified-inbox/04 §5.9). */
export const CONNECT_ATTEMPT_PENDING_STATUSES: readonly string[] = [
  'open',
  'calling_provider',
  'unknown',
];

/** Interval between status reads while an attempt is pending. */
export const CONNECT_ATTEMPT_POLL_INTERVAL_MS = 5000;
