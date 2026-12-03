import { createDatabase } from '@repo/database';
import { betterAuth } from 'better-auth';
import { createAuthMiddleware } from 'better-auth/api';

import { parseEnv } from '../../../src/env';
import { createAuthHandler } from '../../../src/modules/auth/authHandler';
import { initializeMail } from '../../../src/modules/mail';

jest.mock('@repo/database', () => ({
  createDatabase: () => ({ db: {} }),
  accounts: {},
  sessions: {},
  users: {},
  verifications: {},
}));
jest.mock('better-auth', () => ({
  betterAuth: jest.fn(() => ({
    handler: async () => Response.json(null),
    api: { getSession: async () => null },
  })),
}));
jest.mock('better-auth/adapters/drizzle', () => ({ drizzleAdapter: jest.fn() }));
jest.mock('better-auth/api', () => ({ APIError: Error, createAuthMiddleware: jest.fn() }));
jest.mock('better-auth/plugins', () => ({ username: jest.fn() }));
jest.mock('@better-auth/expo', () => ({ expo: jest.fn() }));

const origin = 'https://app.example.test';
const env = parseEnv({
  DATABASE_URL: 'postgres://localhost/example',
  REDIS_URL: 'redis://localhost:6379',
  BETTER_AUTH_URL: 'http://localhost:3001',
  BETTER_AUTH_SECRET: 'test-secret-with-at-least-32-characters',
});
const { db } = createDatabase(env.DATABASE_URL);
const rule = { max: 10, window: 60 };
const user = {
  id: 'user-1',
  email: 'asha@example.test',
  name: 'Asha Rao',
  emailVerified: false,
  createdAt: new Date(),
  updatedAt: new Date(),
};
const url = 'https://api.example.test/verify?token=fixture-token';

afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

/** Creates the real auth module and captures its configuration at the Better Auth boundary. */
function setup(apiKey?: string) {
  initializeMail(apiKey);
  const consume = jest.fn<
    Promise<{ allowed: false; retryAfter: number }>,
    [string, string, typeof rule]
  >();
  const router = createAuthHandler({
    db,
    env,
    corsOrigins: [origin],
    rateLimiter: { consume },
  });
  const options = jest.mocked(betterAuth).mock.calls[0]?.[0];
  if (!options) throw new Error('Expected Better Auth options.');
  return { options, consume, router };
}

it('preserves quota rejections and bypasses the limiter when Redis is unavailable', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  const { options, consume, router } = setup();
  const storage = options.rateLimit?.customStorage;
  if (!storage) throw new Error('Expected rate-limit storage.');
  consume
    .mockResolvedValueOnce({ allowed: false, retryAfter: 5 })
    .mockRejectedValueOnce(new Error('offline'));
  await expect(storage.consume('client-key', rule)).resolves.toEqual({
    allowed: false,
    retryAfter: 5,
  });
  await expect(storage.consume('client-key', rule)).resolves.toEqual({
    allowed: true,
    retryAfter: null,
  });
  expect(consume).toHaveBeenCalledWith('auth', 'client-key', rule);
  expect((await router.request('/')).status).toBe(200);
  await expect(
    options.emailAndPassword?.sendResetPassword?.({ user, url, token: 'fixture-token' })
  ).resolves.toBeUndefined();
  await expect(
    options.emailVerification?.sendVerificationEmail?.({ user, url, token: 'fixture-token' })
  ).resolves.toBeUndefined();
});

it('preserves recovery workflows and logs an unsuccessful mail handoff', async () => {
  const fetch = jest.spyOn(globalThis, 'fetch');
  fetch
    .mockResolvedValueOnce(Response.json({ data: { acknowledged: true, status: 'processed' } }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockRejectedValueOnce(new Error('timeout'));
  const error = jest.spyOn(console, 'error').mockImplementation(() => {});
  const { options } = setup('test-novu-key');
  const reset = options.emailAndPassword?.sendResetPassword;
  const verify = options.emailVerification?.sendVerificationEmail;
  if (!reset || !verify) throw new Error('Expected email hooks.');
  await verify({ user, url, token: 'fixture-token' });
  await reset({ user, url, token: 'fixture-token' });
  await verify({ user, url, token: 'fixture-token' });
  const verificationUrl = new URL(url);
  verificationUrl.searchParams.set('callbackURL', `${origin}/auth?verified=1`);
  expect(fetch.mock.calls[0]?.[1]?.body).toEqual(
    JSON.stringify({
      name: 'account-activation',
      to: { subscriberId: user.id, email: user.email },
      payload: { confirmationLink: verificationUrl.href },
    })
  );
  expect(fetch.mock.calls[1]?.[1]?.body).toEqual(
    JSON.stringify({
      name: 'password-reset',
      to: { subscriberId: user.id, email: user.email },
      payload: { resetLink: url },
    })
  );
  expect(error).toHaveBeenCalledWith('Could not dispatch the password reset email.');
  expect(error).toHaveBeenCalledWith('Could not dispatch the verification email.');
});

it('keeps usernames server-owned and validates password mutations', async () => {
  const { options } = setup();
  const create = options.databaseHooks?.user?.create?.before;
  const update = options.databaseHooks?.user?.update?.before;
  const before = jest.mocked(createAuthMiddleware).mock.calls[0]?.[0];
  if (!create || !update || typeof before !== 'function') throw new Error('Expected auth hooks.');
  await expect(create({ ...user, name: '!!!' }, null)).resolves.toMatchObject({
    data: { username: expect.stringMatching(/^user_/) },
  });
  await expect(update({ ...user, username: 'override' }, null)).resolves.toEqual({ data: user });
  await expect(
    before({ path: '/reset-password' } as Parameters<typeof before>[0])
  ).rejects.toThrow();
  await expect(
    before({ path: '/change-password', body: { newPassword: 'ExamplePass1!' } } as Parameters<
      typeof before
    >[0])
  ).resolves.toBeUndefined();
  await expect(
    before({ path: '/get-session' } as Parameters<typeof before>[0])
  ).resolves.toBeUndefined();
});
