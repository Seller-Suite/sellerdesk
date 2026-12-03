/** Allows `max` requests per `window` seconds; going over blocks the key for `blockSeconds` when set. */
export type RateLimitRule = { window: number; max: number; blockSeconds?: number };

export type RateLimitDecision =
  { allowed: true; retryAfter: null } | { allowed: false; retryAfter: number };

export type RateLimiter = {
  consume(scope: string, key: string, rule: RateLimitRule): Promise<RateLimitDecision>;
  /** Gives back one request that consume counted, for a request that should not have counted against the budget. */
  refund(scope: string, key: string, rule: RateLimitRule): Promise<void>;
};
