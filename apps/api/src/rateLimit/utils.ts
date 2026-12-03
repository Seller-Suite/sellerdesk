import type Redis from 'ioredis';
import { RateLimiterRedis, RateLimiterRes } from 'rate-limiter-flexible';

import type { RateLimiter } from './types';

/** Shares expiring Redis counters across API processes and isolates policies by scope. */
export function createRateLimiter(redis: Redis, namespace: string): RateLimiter {
  const limiters = new Map<string, RateLimiterRedis>();

  return {
    /** Consumes one request and reports when a blocked caller can retry, in seconds. */
    async consume(scope, key, { window, max }) {
      const policy = JSON.stringify([scope, window, max]);
      let limiter = limiters.get(policy);
      if (!limiter) {
        limiter = new RateLimiterRedis({
          storeClient: redis,
          keyPrefix: `${namespace}:${policy}`,
          duration: window,
          points: max,
        });
        limiters.set(policy, limiter);
      }

      try {
        await limiter.consume(key);
        return { allowed: true, retryAfter: null };
      } catch (error) {
        if (error instanceof RateLimiterRes) {
          return { allowed: false, retryAfter: Math.max(1, Math.ceil(error.msBeforeNext / 1000)) };
        }
        throw error;
      }
    },
  };
}
