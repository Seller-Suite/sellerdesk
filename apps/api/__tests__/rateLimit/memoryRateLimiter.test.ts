import { createMemoryRateLimiter } from '../utils/memoryRateLimiter';

it('keeps a block active after the counting window expires', async () => {
  let now = 0;
  const limiter = createMemoryRateLimiter(() => now);
  const rule = { max: 1, window: 10, blockSeconds: 15 };

  await expect(limiter.consume('test', 'key', rule)).resolves.toMatchObject({ allowed: true });
  now = 9_000;
  await expect(limiter.consume('test', 'key', rule)).resolves.toEqual({
    allowed: false,
    retryAfter: 15,
  });
  now = 10_000;
  await expect(limiter.consume('test', 'key', rule)).resolves.toEqual({
    allowed: false,
    retryAfter: 14,
  });
  now = 24_000;
  await expect(limiter.consume('test', 'key', rule)).resolves.toMatchObject({ allowed: true });
});
