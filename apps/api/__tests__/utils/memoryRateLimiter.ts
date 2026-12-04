import type { RateLimiter, RateLimitRule } from '../../src/rateLimit/types';

type Entry = { count: number; windowEndsAt: number; blockedUntil: number };

/** Builds a denied decision with the wait rounded up to whole seconds, as the Redis limiter reports it. */
function denied(waitMs: number) {
  return { allowed: false as const, retryAfter: Math.max(1, Math.ceil(waitMs / 1000)) };
}

/** Creates an in-memory fixed-window limiter with the same block semantics as the Redis limiter, for tests. */
export function createMemoryRateLimiter(clock: () => number = Date.now): RateLimiter {
  const entries = new Map<string, Entry>();

  return {
    /** Counts one request; a request over the limit is denied, and a block rule locks the key for its block length. */
    async consume(scope: string, key: string, rule: RateLimitRule) {
      const now = clock();
      const id = `${scope}:${key}`;
      let entry = entries.get(id);
      if (entry && entry.blockedUntil > now) {
        return denied(entry.blockedUntil - now);
      }

      if (!entry || entry.windowEndsAt <= now) {
        entry = { count: 0, windowEndsAt: now + rule.window * 1000, blockedUntil: 0 };
        entries.set(id, entry);
      }

      entry.count += 1;
      if (entry.count <= rule.max) {
        return { allowed: true as const, retryAfter: null };
      }

      if ((rule.blockSeconds ?? 0) > 0) {
        entry.blockedUntil = now + (rule.blockSeconds ?? 0) * 1000;
        return denied(entry.blockedUntil - now);
      }
      return denied(entry.windowEndsAt - now);
    },

    /** Gives back one counted request while the window is open; the count never drops below zero. */
    async refund(scope: string, key: string) {
      const entry = entries.get(`${scope}:${key}`);
      if (entry && entry.windowEndsAt > clock()) {
        entry.count = Math.max(0, entry.count - 1);
      }
    },
  };
}
