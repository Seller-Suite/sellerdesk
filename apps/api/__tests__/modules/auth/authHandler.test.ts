import { createDatabase } from '@repo/database';
import { betterAuth } from 'better-auth';
import { createAuthMiddleware } from 'better-auth/api';
import { emailOTP } from 'better-auth/plugins';

import { parseEnv } from '../../../src/env';
import { createAuthHandler } from '../../../src/modules/auth/authHandler';
import { initializeMail } from '../../../src/modules/mail';
import type { RateLimiter, RateLimitDecision, RateLimitRule } from '../../../src/rateLimit/types';
import { createMemoryRateLimiter } from '../../utils/memoryRateLimiter';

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
jest.mock('better-auth/plugins', () => ({
  emailOTP: jest.fn(() => ({ id: 'email-otp' })),
  username: jest.fn(() => ({ id: 'username' })),
}));
jest.mock('@better-auth/expo', () => ({ expo: jest.fn(() => ({ id: 'expo' })) }));

const origin = 'https://app.example.test';
const baseEnv = {
  DATABASE_URL: 'postgres://localhost/example',
  REDIS_URL: 'redis://localhost:6379',
  BETTER_AUTH_URL: 'http://localhost:3001',
  BETTER_AUTH_SECRET: 'test-secret-with-at-least-32-characters',
};
const env = parseEnv(baseEnv);
const { db } = createDatabase(env.DATABASE_URL);
const rule: RateLimitRule = { max: 10, window: 60 };
const user = {
  id: 'user-1',
  email: 'asha@example.test',
  name: 'Asha Rao',
  emailVerified: false,
  createdAt: new Date(),
  updatedAt: new Date(),
};
const novuAccepted = { data: { acknowledged: true, status: 'processed' } };

/** The account lookup result that the code sender reads from Better Auth's internal adapter. */
type AccountLookup = { user: { id: string; email: string; emailVerified: boolean } } | null;

type EmailOtpOptions = NonNullable<Parameters<typeof emailOTP>[0]>;
type SendVerificationOtp = NonNullable<EmailOtpOptions['sendVerificationOTP']>;
type SendVerificationOtpContext = Parameters<SendVerificationOtp>[1];
type CodeSenderInput = Parameters<SendVerificationOtp>[0];

let fetchSpy: jest.SpyInstance;

beforeEach(() => {
  // Every test stubs Novu so no mail request reaches the network.
  fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(novuAccepted));
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

/** Creates the real auth module and captures the options it hands to Better Auth and the email-OTP plugin. */
function setup({
  apiKey,
  rateLimiter = createMemoryRateLimiter(),
  environment = env,
}: { apiKey?: string; rateLimiter?: RateLimiter; environment?: typeof env } = {}) {
  initializeMail(apiKey);
  const router = createAuthHandler({ db, env: environment, corsOrigins: [origin], rateLimiter });
  // The most recent call belongs to this setup; earlier calls come from earlier tests in the same file.
  const betterAuthCalls = jest.mocked(betterAuth).mock.calls;
  const otpCalls = jest.mocked(emailOTP).mock.calls;
  const options = betterAuthCalls[betterAuthCalls.length - 1]?.[0];
  const otpOptions = otpCalls[otpCalls.length - 1]?.[0];
  if (!options || !otpOptions) throw new Error('Expected Better Auth and email-OTP options.');
  return { options, otpOptions, router, rateLimiter };
}

/** Builds the slice of the Better Auth context that the code sender reads: an account lookup by email. */
function accountContext(account: AccountLookup) {
  const findUserByEmail = jest.fn(async () => account);
  const context = {
    context: { internalAdapter: { findUserByEmail } },
  } as unknown as SendVerificationOtpContext;
  return { findUserByEmail, context };
}

/** Returns the code sender from the captured email-OTP options. */
function codeSenderOf(otpOptions: EmailOtpOptions): SendVerificationOtp {
  const send = otpOptions.sendVerificationOTP;
  if (!send) throw new Error('Expected the code sender.');
  return send;
}

describe('auth configuration', () => {
  it('requires a verified email, applies the password policy, and revokes other sessions on reset', () => {
    const { options } = setup();

    expect(options.emailAndPassword).toEqual({
      enabled: true,
      requireEmailVerification: true,
      minPasswordLength: 8,
      revokeSessionsOnPasswordReset: true,
    });
    expect(options.emailVerification).toEqual({
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      beforeEmailVerification: expect.any(Function),
    });
  });

  it('issues six-digit codes that expire in ten minutes, stored as a keyed hash, with a ten-guess plugin budget', () => {
    const { otpOptions } = setup();

    expect(otpOptions).toMatchObject({
      otpLength: 6,
      expiresIn: 600,
      allowedAttempts: 10,
      storeOTP: { hash: expect.any(Function) },
      resendStrategy: 'rotate',
      disableSignUp: true,
      overrideDefaultEmailVerification: true,
    });
  });

  it('runs Better Auth background tasks without awaiting them, so mail never delays a response', () => {
    const { options } = setup();

    expect(options.advanced?.backgroundTasks?.handler).toEqual(expect.any(Function));
  });

  it('turns off the link-based, passwordless and email-change endpoints', () => {
    const { options } = setup();

    expect(options.disabledPaths).toEqual(
      expect.arrayContaining([
        '/send-verification-email',
        '/verify-email',
        '/request-password-reset',
        '/reset-password',
        '/forget-password/email-otp',
        '/sign-in/email-otp',
        '/email-otp/request-email-change',
        '/email-otp/change-email',
        '/change-email',
        '/delete-user/callback',
      ])
    );
  });

  it('lists only the social providers that have credentials and never Instagram', async () => {
    const { router } = setup();
    expect(await (await router.request('/providers')).json()).toEqual({ providers: [] });

    const withGoogle = parseEnv({
      ...baseEnv,
      GOOGLE_CLIENT_ID: 'test-google-id',
      GOOGLE_CLIENT_SECRET: 'test-google-secret',
    });
    const configured = setup({ environment: withGoogle });

    expect(await (await configured.router.request('/providers')).json()).toEqual({
      providers: ['google'],
    });
    expect(configured.options.socialProviders).toEqual({
      google: {
        clientId: 'test-google-id',
        clientSecret: 'test-google-secret',
        requireEmailVerification: true,
      },
    });
  });

  it('keeps usernames server-owned on create and ignores username changes on update', async () => {
    const { options } = setup();
    const create = options.databaseHooks?.user?.create?.before;
    const update = options.databaseHooks?.user?.update?.before;
    if (!create || !update) throw new Error('Expected user hooks.');

    await expect(create({ ...user, name: '!!!' }, null)).resolves.toMatchObject({
      data: { username: expect.stringMatching(/^user_/) },
    });
    await expect(update({ ...user, username: 'override' }, null)).resolves.toEqual({ data: user });
  });
});

describe('password policy hook', () => {
  it('applies the shared policy to code resets and password changes, and leaves other paths alone', async () => {
    setup();
    const before = jest.mocked(createAuthMiddleware).mock.calls[0]?.[0];
    if (typeof before !== 'function') throw new Error('Expected the auth middleware.');
    const run = (input: object) => before(input as Parameters<typeof before>[0]);

    // A code reset reads the new password from the `password` field.
    await expect(
      run({ path: '/email-otp/reset-password', body: { password: 'abcdefgh' } })
    ).rejects.toThrow();
    await expect(
      run({ path: '/email-otp/reset-password', body: { newPassword: 'ghijkl34' } })
    ).rejects.toThrow();
    await expect(
      run({ path: '/email-otp/reset-password', body: { password: 'ghijkl34' } })
    ).resolves.toBeUndefined();

    await expect(
      run({ path: '/change-password', body: { newPassword: 'abcdefgh' } })
    ).rejects.toThrow();
    await expect(run({ path: '/change-password', body: undefined })).rejects.toThrow();
    await expect(
      run({ path: '/change-password', body: { newPassword: 'ghijkl34' } })
    ).resolves.toBeUndefined();

    await expect(run({ path: '/get-session' })).resolves.toBeUndefined();
  });
});

describe('rate limiting', () => {
  it('uses the shared limiter for endpoint limits and fails open when its storage is unavailable', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const consume = jest
      .fn<Promise<RateLimitDecision>, [string, string, RateLimitRule]>()
      .mockResolvedValueOnce({ allowed: false, retryAfter: 5 })
      .mockRejectedValueOnce(new Error('offline'));
    const refund = jest.fn(async () => undefined);
    const { options } = setup({ rateLimiter: { consume, refund } });
    const storage = options.rateLimit?.customStorage;
    if (!storage) throw new Error('Expected rate-limit storage.');

    await expect(storage.consume('client-key', rule)).resolves.toEqual({
      allowed: false,
      retryAfter: 5,
    });
    await expect(storage.consume('client-key', rule)).resolves.toEqual({
      allowed: true,
      retryAfter: null,
    });
    expect(consume).toHaveBeenCalledWith('auth', 'client-key', rule);
    expect(error).toHaveBeenCalledWith('Auth rate-limit storage is unavailable.');
  });
});

describe('code email dispatch', () => {
  it('mails a verification code to an unverified account through the verification workflow', async () => {
    const { otpOptions } = setup({ apiKey: 'test-novu-key' });
    const { context } = accountContext({ user });

    await codeSenderOf(otpOptions)(
      { email: user.email, otp: '123456', type: 'email-verification' },
      context
    );

    expect(fetchSpy.mock.calls[0]?.[1]?.body).toEqual(
      JSON.stringify({
        name: env.NOVU_VERIFICATION_WORKFLOW,
        to: { subscriberId: user.id, email: user.email },
        payload: {
          code: '123456',
          subject: 'Your SellerDesk verification code',
          text: 'Your SellerDesk verification code is 123456. It expires in 10 minutes.',
        },
      })
    );
  });

  it('mails a password reset code to a verified account through the reset workflow', async () => {
    const { otpOptions } = setup({ apiKey: 'test-novu-key' });
    const { context } = accountContext({ user: { ...user, emailVerified: true } });

    await codeSenderOf(otpOptions)(
      { email: user.email, otp: '654321', type: 'forget-password' },
      context
    );

    expect(fetchSpy.mock.calls[0]?.[1]?.body).toEqual(
      JSON.stringify({
        name: env.NOVU_PASSWORD_RESET_WORKFLOW,
        to: { subscriberId: user.id, email: user.email },
        payload: {
          code: '654321',
          subject: 'Your SellerDesk password reset code',
          text: 'Your SellerDesk password reset code is 654321. It expires in 10 minutes.',
        },
      })
    );
  });

  it('never mails an email-verification code to an already verified account', async () => {
    const { otpOptions } = setup({ apiKey: 'test-novu-key' });
    const { context } = accountContext({ user: { ...user, emailVerified: true } });

    await codeSenderOf(otpOptions)(
      { email: user.email, otp: '123456', type: 'email-verification' },
      context
    );

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('mails nothing when no account matches the address', async () => {
    const { otpOptions } = setup({ apiKey: 'test-novu-key' });
    const { context } = accountContext(null);

    await codeSenderOf(otpOptions)(
      { email: 'nobody@example.test', otp: '123456', type: 'forget-password' },
      context
    );

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('ignores purposes that SellerDesk does not issue codes for', async () => {
    const { otpOptions } = setup({ apiKey: 'test-novu-key' });
    const { findUserByEmail, context } = accountContext({ user });

    await codeSenderOf(otpOptions)({ email: user.email, otp: '123456', type: 'sign-in' }, context);

    expect(findUserByEmail).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('mails nothing when Better Auth supplies no request context', async () => {
    const { otpOptions } = setup({ apiKey: 'test-novu-key' });

    await expect(
      codeSenderOf(otpOptions)(
        { email: user.email, otp: '123456', type: 'email-verification' },
        undefined as SendVerificationOtpContext
      )
    ).resolves.toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('logs a failed mail handoff, both rejected and unprocessed, without failing the request', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    fetchSpy
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockRejectedValueOnce(new Error('timeout'));
    const { otpOptions } = setup({ apiKey: 'test-novu-key' });
    const send = codeSenderOf(otpOptions);
    const { context } = accountContext({ user });
    const input: CodeSenderInput = { email: user.email, otp: '123456', type: 'email-verification' };

    await expect(send(input, context)).resolves.toBeUndefined();
    await expect(send(input, context)).resolves.toBeUndefined();

    expect(error).toHaveBeenCalledTimes(2);
    expect(error).toHaveBeenCalledWith('Could not dispatch the one-time code email.');
  });

  it('skips mail entirely when no Novu key is configured', async () => {
    const { otpOptions } = setup();
    const { context } = accountContext({ user });

    await expect(
      codeSenderOf(otpOptions)(
        { email: user.email, otp: '123456', type: 'email-verification' },
        context
      )
    ).resolves.toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
