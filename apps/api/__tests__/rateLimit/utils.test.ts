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

it('gives back one point on the same Redis key that consume counted', async () => {
  const consumed: string[] = [];
  const rewarded: { key: string; points: number }[] = [];
  jest.spyOn(RateLimiterRedis.prototype, 'consume').mockImplementation(
    /** Records the Redis key that a consume counted. */
    async function (this: RateLimiterRedis, key) {
      consumed.push(this.getKey(key));
      return new RateLimiterRes();
    }
  );
  jest.spyOn(RateLimiterRedis.prototype, 'reward').mockImplementation(
    /** Records the Redis key and the points handed back. */
    async function (this: RateLimiterRedis, key, points) {
      rewarded.push({ key: this.getKey(key), points: points ?? 1 });
      return new RateLimiterRes();
    }
  );
  const limiter = createRateLimiter(new Redis({ lazyConnect: true }), 'test');
  const lockout = { window: 900, max: 5, blockSeconds: 900 };

  await limiter.consume('auth-otp-attempt', 'subject', lockout);
  await limiter.refund('auth-otp-attempt', 'subject', lockout);

  expect(rewarded).toEqual([{ key: consumed[0], points: 1 }]);
});

it('passes the block duration to the Redis limiter and keeps lockout policies apart from plain ones', async () => {
  const blocks: number[] = [];
  const keys: string[] = [];
  jest.spyOn(RateLimiterRedis.prototype, 'consume').mockImplementation(
    /** Records the block duration and Redis key of each policy. */
    async function (this: RateLimiterRedis, key) {
      blocks.push(this.blockDuration);
      keys.push(this.getKey(key));
      return new RateLimiterRes();
    }
  );
  const limiter = createRateLimiter(new Redis({ lazyConnect: true }), 'test');

  await limiter.consume('auth-otp-attempt', 'subject', { window: 900, max: 5, blockSeconds: 900 });
  await limiter.consume('auth-otp-attempt', 'subject', { window: 900, max: 5 });

  expect(blocks).toEqual([900, 0]);
  expect(keys[0]).not.toBe(keys[1]);
});
