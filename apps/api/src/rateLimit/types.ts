export type RateLimitRule = { window: number; max: number };

export type RateLimitDecision =
  { allowed: true; retryAfter: null } | { allowed: false; retryAfter: number };

export type RateLimiter = {
  consume(scope: string, key: string, rule: RateLimitRule): Promise<RateLimitDecision>;
};
