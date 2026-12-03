import Redis from 'ioredis';
import { RateLimiterRedis, RateLimiterRes } from 'rate-limiter-flexible';

import { createRateLimiter } from '../../src/rateLimit/utils';

const rule = { window: 60, max: 5 };

afterEach(() => jest.restoreAllMocks());

it('isolates Redis counters by environment, flow, and policy', async () => {
  const redis = new Redis({ lazyConnect: true });
  const keys: string[] = [];
  jest.spyOn(RateLimiterRedis.prototype, 'consume').mockImplementation(
    /** Records the Redis key that this policy would consume. */
    async function (this: RateLimiterRedis, key) {
      keys.push(this.getKey(key));
      return new RateLimiterRes();
    }
  );
  const limiter = createRateLimiter(redis, 'test');

  await expect(limiter.consume('auth', 'subject', rule)).resolves.toEqual({
    allowed: true,
    retryAfter: null,
  });
  await limiter.consume('auth', 'subject', rule);
  await limiter.consume('uploads', 'subject', rule);
  await limiter.consume('auth', 'subject', { ...rule, max: 10 });
  await createRateLimiter(redis, 'staging').consume('auth', 'subject', rule);

  expect(keys[0]).toBe(keys[1]);
  expect(new Set(keys).size).toBe(4);
});

it('rounds wait times up and propagates Redis failures separately from quota denials', async () => {
  const limiter = createRateLimiter(new Redis({ lazyConnect: true }), 'test');
  const unavailable = new Error('Redis unavailable');
  jest
    .spyOn(RateLimiterRedis.prototype, 'consume')
    .mockRejectedValueOnce(new RateLimiterRes(0, 1001))
    .mockRejectedValueOnce(unavailable);

  await expect(limiter.consume('auth', 'subject', rule)).resolves.toEqual({
    allowed: false,
    retryAfter: 2,
  });
  await expect(limiter.consume('auth', 'subject', rule)).rejects.toBe(unavailable);
});
