import type Redis from 'ioredis';
import { RateLimiterRedis, RateLimiterRes } from 'rate-limiter-flexible';

import type { RateLimiter, RateLimitRule } from './types';

/** Shares expiring Redis counters across API processes and isolates policies by scope. */
export function createRateLimiter(redis: Redis, namespace: string): RateLimiter {
  const limiters = new Map<string, RateLimiterRedis>();

  /** Returns the Redis limiter for one scope and rule, creating it on first use. */
  function limiterFor(scope: string, { window, max, blockSeconds = 0 }: RateLimitRule) {
    // The block duration is part of the policy so two rules that differ only in lockout never share a limiter.
    const policy = JSON.stringify([scope, window, max, blockSeconds]);
    let limiter = limiters.get(policy);
    if (!limiter) {
      limiter = new RateLimiterRedis({
        storeClient: redis,
        keyPrefix: `${namespace}:${policy}`,
        duration: window,
        points: max,
        blockDuration: blockSeconds,
      });
      limiters.set(policy, limiter);
    }
    return limiter;
  }

  return {
    /** Consumes one request and reports when a blocked caller can retry, in seconds. */
    async consume(scope, key, rule) {
      try {
        await limiterFor(scope, rule).consume(key);
        return { allowed: true, retryAfter: null };
      } catch (error) {
        if (error instanceof RateLimiterRes) {
          return { allowed: false, retryAfter: Math.max(1, Math.ceil(error.msBeforeNext / 1000)) };
        }
        throw error;
      }
    },

    /** Gives back one point on the same policy and key; an active block stays in place. */
    async refund(scope, key, rule) {
      await limiterFor(scope, rule).reward(key, 1);
    },
  };
}
