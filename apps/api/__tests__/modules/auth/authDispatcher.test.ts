import { authErrorEnvelopeSchema } from '@repo/contracts';

import { createAuthDispatcher } from '../../../src/modules/auth/authDispatcher';
import { createOtpGuards } from '../../../src/modules/auth/otp/guards';
import type { EmailAccount } from '../../../src/modules/auth/types';
import { createMemoryRateLimiter } from '../../utils/memoryRateLimiter';

// The dispatcher only needs the table references, so the database package is replaced rather than loaded.
jest.mock('@repo/database', () => ({
  users: { id: 'id', email: 'email', emailVerified: 'emailVerified' },
}));

const ONE_HOUR_SECONDS = 60 * 60;
const COOLDOWN_SECONDS = 30;

/** Echoes the forwarded JSON body as a successful Better Auth response. */
async function echoUpstream(request: Request) {
  return Response.json(await request.json());
}

/** Sends the dispatcher's requests to a stubbed Better Auth handler on a controllable clock and records what it receives. */
function setup({
  mailEnabled = true,
  account = null,
  upstream = echoUpstream,
}: {
  mailEnabled?: boolean;
  account?: EmailAccount | null;
  upstream?: (request: Request) => Promise<Response>;
} = {}) {
  let nowMs = 0;
  // The upstream gets a clone so the recorded request body stays readable for assertions.
  const handler = jest.fn((request: Request) => upstream(request.clone()));
  const findEmailAccount = jest.fn(async (_email: string) => account);
  const dispatchAuthRequest = createAuthDispatcher(handler, {
    mailEnabled,
    otpGuards: createOtpGuards(createMemoryRateLimiter(() => nowMs)),
    findEmailAccount,
  });
  return {
    handler,
    findEmailAccount,
    /** Moves the test clock forward so cooldowns and the hourly cap can expire. */
    advance: (seconds: number) => {
      nowMs += seconds * 1000;
    },
    post: (path: string, body: object) =>
      dispatchAuthRequest(
        new Request(`https://api.example.com/api/auth${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
      ),
    get: (path: string) =>
      dispatchAuthRequest(
        new Request(`https://api.example.com/api/auth${path}`, { method: 'GET' })
      ),
    /** Reads the JSON body that the stubbed Better Auth handler received on a given call. */
    forwardedBody: async (call = 0) => {
      const request = handler.mock.calls[call]?.[0];
      if (!request) throw new Error(`Better Auth was not called ${call + 1} time(s).`);
      return request.json();
    },
  };
}

/** Builds a failed upstream response with a Better Auth style error body. */
function upstreamError(status: number, body: object, headers: Record<string, string> = {}) {
  return async () => Response.json(body, { status, headers });
}

describe('sign-up', () => {
  it('forwards only normalized sign-up input and derives the display name from the email', async () => {
    const { post, forwardedBody } = setup();
    const response = await post('/sign-up/email', {
      email: 'Asha.Rao@Example.com',
      password: 'abcdef12',
      displayName: '',
      role: 'admin',
      emailVerified: true,
      username: 'other-user',
      callbackURL: 'https://other.example',
    });

    expect(response.status).toBe(200);
    expect(await forwardedBody()).toEqual({
      email: 'asha.rao@example.com',
      password: 'abcdef12',
      name: 'Asha Rao',
    });
  });

  it('uses a supplied display name', async () => {
    const { post, forwardedBody } = setup();
    await post('/sign-up/email', {
      email: 'asha@example.com',
      password: 'abcdef12',
      displayName: ' Asha Rao ',
    });

    expect(await forwardedBody()).toMatchObject({ name: 'Asha Rao' });
  });

  it('reports an existing address without creating an account', async () => {
    const { post, handler } = setup({ account: { emailVerified: false } });
    const response = await post('/sign-up/email', {
      email: 'asha@example.com',
      password: 'abcdef12',
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: {
        code: 'email_already_registered',
        message: 'An account with this email already exists. Sign in or reset your password.',
      },
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it('starts the resend cooldown once the account and its first code exist', async () => {
    const { post, handler } = setup();
    expect(
      (await post('/sign-up/email', { email: 'asha@example.com', password: 'abcdef12' })).status
    ).toBe(200);

    const resend = await post('/email-otp/send-verification-otp', { email: 'asha@example.com' });
    expect(resend.status).toBe(429);
    expect(await resend.json()).toMatchObject({
      error: { code: 'resend_too_soon', retryAfterSeconds: 30 },
    });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('does not start the cooldown when Better Auth rejects the sign-up', async () => {
    const { post } = setup({
      upstream: upstreamError(422, { code: 'FAILED_TO_CREATE_USER', message: 'x' }),
    });
    const response = await post('/sign-up/email', {
      email: 'asha@example.com',
      password: 'abcdef12',
    });

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      error: { code: 'unknown', message: 'Something went wrong. Please try again.' },
    });

    // A resend still reaches Better Auth (and fails the same way), which shows no cooldown was started.
    const resend = await post('/email-otp/send-verification-otp', { email: 'asha@example.com' });
    expect(resend.status).toBe(422);
  });

  it('answers 503 without calling Better Auth when mail is unconfigured', async () => {
    const { post, handler } = setup({ mailEnabled: false });
    const response = await post('/sign-up/email', {
      email: 'asha@example.com',
      password: 'abcdef12',
    });

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: {
        code: 'auth_email_unavailable',
        message: 'Account email is unavailable right now.',
      },
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it('rejects a weak password before any lookup or forwarding', async () => {
    const { post, handler, findEmailAccount } = setup();
    const response = await post('/sign-up/email', {
      email: 'asha@example.com',
      password: 'abcdefgh',
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: {
        code: 'validation_failed',
        message: 'Use at least 8 characters, including a letter and number.',
        fields: { password: 'Use at least 8 characters, including a letter and number.' },
      },
    });
    expect(findEmailAccount).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });
});

describe('email verification codes', () => {
  it('resends with the email-verification type regardless of what the client sent', async () => {
    const { post, forwardedBody } = setup({ account: { emailVerified: false } });
    const response = await post('/email-otp/send-verification-otp', {
      email: 'Asha@Example.com',
      type: 'sign-in',
    });

    expect(response.status).toBe(200);
    expect(await forwardedBody()).toEqual({
      email: 'asha@example.com',
      type: 'email-verification',
    });
  });

  it('refuses a resend inside the cooldown and reports the remaining wait', async () => {
    const { post, handler } = setup();
    await post('/email-otp/send-verification-otp', { email: 'asha@example.com' });
    const response = await post('/email-otp/send-verification-otp', { email: 'asha@example.com' });

    expect(response.status).toBe(429);
    const body = (await response.json()) as { error: { code: string; retryAfterSeconds: number } };
    expect(body.error.code).toBe('resend_too_soon');
    expect(body.error.retryAfterSeconds).toBeGreaterThan(0);
    expect(body.error.retryAfterSeconds).toBeLessThanOrEqual(COOLDOWN_SECONDS);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('answers a verified account with the same success reply Better Auth gives, and never forwards the request', async () => {
    const { post, handler } = setup({ account: { emailVerified: true } });
    const response = await post('/email-otp/send-verification-otp', { email: 'asha@example.com' });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    expect(handler).not.toHaveBeenCalled();
  });

  it('still applies the cooldown to a verified account, so its replies match an unverified one', async () => {
    const { post } = setup({ account: { emailVerified: true } });
    await post('/email-otp/send-verification-otp', { email: 'asha@example.com' });

    const second = await post('/email-otp/send-verification-otp', { email: 'asha@example.com' });
    expect(second.status).toBe(429);
    expect(await second.json()).toMatchObject({
      error: { code: 'resend_too_soon', retryAfterSeconds: 30 },
    });
  });

  it('forwards a resend for an unverified account to Better Auth', async () => {
    const { post, handler } = setup({ account: { emailVerified: false } });
    expect(
      (await post('/email-otp/send-verification-otp', { email: 'asha@example.com' })).status
    ).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('answers 503 for resend when mail is unconfigured', async () => {
    const { post, handler } = setup({ mailEnabled: false });
    expect(
      (await post('/email-otp/send-verification-otp', { email: 'asha@example.com' })).status
    ).toBe(503);
    expect(handler).not.toHaveBeenCalled();
  });

  it('returns the success response with its session cookie after a correct code', async () => {
    const { post, forwardedBody } = setup({
      upstream: async () =>
        Response.json(
          { status: true, token: 'session-token', user: { emailVerified: true } },
          { headers: { 'Set-Cookie': 'better-auth.session_token=session-token; Path=/' } }
        ),
    });
    const response = await post('/email-otp/verify-email', {
      email: 'asha@example.com',
      code: '123456',
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('Set-Cookie')).toContain('better-auth.session_token=session-token');
    expect(await forwardedBody()).toEqual({ email: 'asha@example.com', otp: '123456' });
  });

  it('maps a wrong code to invalid_code and an expired code to code_expired', async () => {
    const wrong = setup({
      upstream: upstreamError(400, { code: 'INVALID_OTP', message: 'Invalid OTP' }),
    });
    const wrongResponse = await wrong.post('/email-otp/verify-email', {
      email: 'asha@example.com',
      code: '111111',
    });
    expect(wrongResponse.status).toBe(400);
    expect(await wrongResponse.json()).toMatchObject({ error: { code: 'invalid_code' } });

    const expired = setup({
      upstream: upstreamError(400, { code: 'OTP_EXPIRED', message: 'OTP expired' }),
    });
    const expiredResponse = await expired.post('/email-otp/verify-email', {
      email: 'asha@example.com',
      code: '111111',
    });
    expect(await expiredResponse.json()).toMatchObject({
      error: { code: 'code_expired', message: 'That code has expired. Request a new one.' },
    });
  });

  it('locks the address after five wrong attempts and blocks the sixth for 15 minutes', async () => {
    const { post, handler } = setup({
      upstream: upstreamError(400, { code: 'INVALID_OTP', message: 'Invalid OTP' }),
    });
    const attempt = () =>
      post('/email-otp/verify-email', { email: 'asha@example.com', code: '111111' });

    for (let index = 0; index < 5; index += 1) {
      expect((await attempt()).status).toBe(400);
    }
    const locked = await attempt();

    expect(locked.status).toBe(429);
    expect(await locked.json()).toEqual({
      error: {
        code: 'too_many_attempts',
        message: 'Too many attempts. Please wait and try again.',
        retryAfterSeconds: 900,
      },
    });
    expect(handler).toHaveBeenCalledTimes(5);
  });

  it('keeps the attempt budget separate for each address', async () => {
    const { post } = setup({
      upstream: upstreamError(400, { code: 'INVALID_OTP', message: 'Invalid OTP' }),
    });
    for (let index = 0; index < 6; index += 1) {
      await post('/email-otp/verify-email', { email: 'asha@example.com', code: '111111' });
    }

    const other = await post('/email-otp/verify-email', {
      email: 'ravi@example.com',
      code: '111111',
    });
    expect(other.status).toBe(400);
  });

  it('rejects a code that is not six digits without spending an attempt', async () => {
    const { post, handler } = setup();
    const response = await post('/email-otp/verify-email', {
      email: 'asha@example.com',
      code: '12345',
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: 'validation_failed' } });
    expect(handler).not.toHaveBeenCalled();
  });
});

describe('code send limits', () => {
  it('allows five code emails an hour per purpose and refuses the sixth until the hour resets', async () => {
    const { post, handler, advance } = setup();
    for (let index = 0; index < 5; index += 1) {
      expect(
        (await post('/email-otp/send-verification-otp', { email: 'asha@example.com' })).status
      ).toBe(200);
      advance(COOLDOWN_SECONDS);
    }

    // Five sends span 150 seconds, so the hour that began with the first send has 3450 seconds left.
    const blocked = await post('/email-otp/send-verification-otp', { email: 'asha@example.com' });
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toEqual({
      error: {
        code: 'resend_too_soon',
        message: 'Please wait before requesting another code.',
        retryAfterSeconds: ONE_HOUR_SECONDS - 5 * COOLDOWN_SECONDS,
      },
    });
    expect(handler).toHaveBeenCalledTimes(5);

    advance(ONE_HOUR_SECONDS - 5 * COOLDOWN_SECONDS);
    expect(
      (await post('/email-otp/send-verification-otp', { email: 'asha@example.com' })).status
    ).toBe(200);
  });

  it('counts the first code of a sign-up toward the hourly cap', async () => {
    const { post, advance } = setup();
    expect(
      (await post('/sign-up/email', { email: 'asha@example.com', password: 'abcdef12' })).status
    ).toBe(200);
    for (let index = 0; index < 4; index += 1) {
      advance(COOLDOWN_SECONDS);
      expect(
        (await post('/email-otp/send-verification-otp', { email: 'asha@example.com' })).status
      ).toBe(200);
    }

    advance(COOLDOWN_SECONDS);
    expect(
      (await post('/email-otp/send-verification-otp', { email: 'asha@example.com' })).status
    ).toBe(429);
  });

  it('refuses a sign-up without calling Better Auth once the address has used its verification sends', async () => {
    const { post, handler, advance } = setup();
    for (let index = 0; index < 5; index += 1) {
      await post('/email-otp/send-verification-otp', { email: 'asha@example.com' });
      advance(COOLDOWN_SECONDS);
    }
    const handledBefore = handler.mock.calls.length;

    const signUp = await post('/sign-up/email', {
      email: 'asha@example.com',
      password: 'abcdef12',
    });
    expect(signUp.status).toBe(429);
    expect(await signUp.json()).toMatchObject({
      error: { code: 'resend_too_soon', retryAfterSeconds: 3450 },
    });
    expect(handler.mock.calls.length).toBe(handledBefore);
  });

  it('gives each purpose its own hourly budget', async () => {
    const { post, advance } = setup();
    for (let index = 0; index < 5; index += 1) {
      await post('/email-otp/send-verification-otp', { email: 'asha@example.com' });
      advance(COOLDOWN_SECONDS);
    }

    expect(
      (await post('/email-otp/request-password-reset', { email: 'asha@example.com' })).status
    ).toBe(200);
  });
});

describe('password recovery by code', () => {
  it('answers identically for known and unknown addresses', async () => {
    // Better Auth returns the same success body whether or not the address has an account.
    const neutralUpstream = async () => Response.json({ success: true });
    const known = setup({ upstream: neutralUpstream, account: { emailVerified: true } });
    const unknown = setup({ upstream: neutralUpstream });
    const knownResponse = await known.post('/email-otp/request-password-reset', {
      email: 'asha@example.com',
    });
    const unknownResponse = await unknown.post('/email-otp/request-password-reset', {
      email: 'nobody@example.com',
    });

    expect(knownResponse.status).toBe(200);
    expect(unknownResponse.status).toBe(200);
    expect(await knownResponse.json()).toEqual(await unknownResponse.json());
  });

  it('refuses a second recovery code inside the cooldown for any address', async () => {
    const { post } = setup();
    await post('/email-otp/request-password-reset', { email: 'nobody@example.com' });
    const response = await post('/email-otp/request-password-reset', {
      email: 'nobody@example.com',
    });

    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ error: { code: 'resend_too_soon' } });
  });

  it('answers 503 for a recovery request when mail is unconfigured', async () => {
    const { post, handler } = setup({ mailEnabled: false });
    expect(
      (await post('/email-otp/request-password-reset', { email: 'asha@example.com' })).status
    ).toBe(503);
    expect(handler).not.toHaveBeenCalled();
  });

  it('checks a recovery code with the forget-password type', async () => {
    const { post, forwardedBody } = setup();
    const response = await post('/email-otp/check-verification-otp', {
      email: 'asha@example.com',
      code: '123456',
    });

    expect(response.status).toBe(200);
    expect(await forwardedBody()).toEqual({
      email: 'asha@example.com',
      type: 'forget-password',
      otp: '123456',
    });
  });

  it('resets the password with the code and forwards only the new password', async () => {
    const { post, forwardedBody } = setup();
    const response = await post('/email-otp/reset-password', {
      email: 'asha@example.com',
      code: '123456',
      newPassword: 'ghijkl34',
      confirmPassword: 'ghijkl34',
    });

    expect(response.status).toBe(200);
    expect(await forwardedBody()).toEqual({
      email: 'asha@example.com',
      otp: '123456',
      password: 'ghijkl34',
    });
  });

  it('rejects a reset whose confirmation does not match, without spending an attempt', async () => {
    const { post, handler } = setup();
    const response = await post('/email-otp/reset-password', {
      email: 'asha@example.com',
      code: '123456',
      newPassword: 'ghijkl34',
      confirmPassword: 'ghijkl35',
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: {
        code: 'validation_failed',
        message: 'Passwords do not match.',
        fields: { confirmPassword: 'Passwords do not match.' },
      },
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it('rejects a reset whose new password breaks the policy', async () => {
    const { post, handler } = setup();
    const response = await post('/email-otp/reset-password', {
      email: 'asha@example.com',
      code: '123456',
      newPassword: 'abcdefgh',
      confirmPassword: 'abcdefgh',
    });

    expect(response.status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
  });

  it('maps a throttled upstream check to too_many_attempts and keeps the upstream retry delay', async () => {
    const { post } = setup({
      upstream: upstreamError(429, { message: 'Too many requests.' }, { 'X-Retry-After': '42' }),
    });
    const response = await post('/email-otp/check-verification-otp', {
      email: 'asha@example.com',
      code: '123456',
    });

    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({
      error: {
        code: 'too_many_attempts',
        message: 'Too many attempts. Please wait and try again.',
        retryAfterSeconds: 42,
      },
    });
  });

  it('maps an upstream reset failure to its code without leaking the upstream message', async () => {
    const { post } = setup({
      upstream: upstreamError(400, { code: 'PASSWORD_TOO_SHORT', message: 'Internal detail' }),
    });
    const response = await post('/email-otp/reset-password', {
      email: 'asha@example.com',
      code: '123456',
      newPassword: 'ghijkl34',
      confirmPassword: 'ghijkl34',
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: { code: 'unknown', message: 'Something went wrong. Please try again.' },
    });
  });
});

describe('sign-in and other auth routes', () => {
  it.each([
    ['/sign-in/email', { email: 'Asha@Example.com', password: 'abcdef12', rememberMe: true }],
    ['/sign-in/username', { username: 'asha', password: 'abcdef12' }],
    ['/change-password', { currentPassword: 'abcdef12', newPassword: 'ghijkl34' }],
  ])('validates and handles %s', async (path, body) => {
    const { handler, post } = setup();
    expect((await post(path, body)).status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('maps wrong credentials to invalid_credentials and unverified accounts to email_not_verified', async () => {
    const wrong = setup({
      upstream: upstreamError(401, { code: 'INVALID_EMAIL_OR_PASSWORD', message: 'x' }),
    });
    const wrongResponse = await wrong.post('/sign-in/email', {
      email: 'asha@example.com',
      password: 'abcdef12',
    });
    expect(wrongResponse.status).toBe(401);
    expect(await wrongResponse.json()).toEqual({
      error: { code: 'invalid_credentials', message: 'Incorrect email or password.' },
    });

    const unverified = setup({
      upstream: upstreamError(403, { code: 'EMAIL_NOT_VERIFIED', message: 'x' }),
    });
    const unverifiedResponse = await unverified.post('/sign-in/username', {
      username: 'asha',
      password: 'abcdef12',
    });
    expect(unverifiedResponse.status).toBe(403);
    expect(await unverifiedResponse.json()).toMatchObject({
      error: { code: 'email_not_verified' },
    });
  });

  it('maps a throttled sign-in without a retry header to too_many_attempts and omits the delay', async () => {
    const { post } = setup({
      upstream: upstreamError(429, { message: 'Too many requests.' }, { 'X-Retry-After': 'soon' }),
    });
    const response = await post('/sign-in/email', {
      email: 'asha@example.com',
      password: 'abcdef12',
    });

    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({
      error: {
        code: 'too_many_attempts',
        message: 'Too many attempts. Please wait and try again.',
      },
    });
  });

  it('keeps a non-JSON upstream failure as an unknown error with its HTTP status', async () => {
    const { post } = setup({
      upstream: async () => new Response('<html>gateway</html>', { status: 502 }),
    });
    const response = await post('/sign-in/email', {
      email: 'asha@example.com',
      password: 'abcdef12',
    });

    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ error: { code: 'unknown' } });
  });

  it('forwards only provider and callback fields for redirect-based social sign-in', async () => {
    const { post, forwardedBody } = setup();
    const response = await post('/sign-in/social', {
      provider: 'google',
      callbackURL: '/',
      idToken: { token: 'untrusted' },
      scopes: ['unexpected-scope'],
    });

    expect(await response.json()).toEqual({ provider: 'google', callbackURL: '/' });
    expect(await forwardedBody()).toEqual({ provider: 'google', callbackURL: '/' });
  });

  it('refuses a social provider outside the recognised list', async () => {
    const { post, handler } = setup();
    expect((await post('/sign-in/social', { provider: 'linkedin' })).status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
  });

  it('discards user-supplied role and username on profile updates', async () => {
    const { post } = setup();
    expect(
      await (await post('/update-user', { name: 'Asha', role: 'admin', username: 'other' })).json()
    ).toEqual({ name: 'Asha' });
  });

  it('passes other GET requests through to Better Auth', async () => {
    const { get, handler } = setup({ upstream: async () => Response.json({ session: null }) });
    expect((await get('/get-session')).status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('rejects malformed JSON before calling the auth handler', async () => {
    const { handler } = setup();
    const dispatch = createAuthDispatcher(handler, {
      mailEnabled: true,
      otpGuards: createOtpGuards(createMemoryRateLimiter()),
      findEmailAccount: async () => null,
    });
    const response = await dispatch(
      new Request('https://api.example.com/api/auth/sign-in/email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{',
      })
    );

    expect(response.status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
  });
});

describe('retired and link-based endpoints', () => {
  it.each([
    ['GET', '/reset-password/'],
    ['GET', '//reset-password'],
    ['GET', '/%72eset-password'],
    ['POST', '/reset-password'],
    ['GET', '/reset-password/token-value'],
    ['GET', '//reset-password/token-value'],
    ['GET', '/%72eset-password/token-value'],
    ['GET', '/reset-password%2Ftoken-value'],
    ['POST', '/reset-password/token-value'],
    ['POST', '/send-verification-email'],
    ['GET', '/verify-email?token=abc'],
    ['POST', '/request-password-reset'],
    ['POST', '/sign-in/email-otp'],
    ['POST', '/change-email'],
    ['GET', '/delete-user/callback?token=abc'],
    ['GET', '/%E0%A4%A'],
  ])('refuses %s %s with 404 before Better Auth sees it', async (method, path) => {
    const { handler } = setup();
    const dispatch = createAuthDispatcher(handler, {
      mailEnabled: true,
      otpGuards: createOtpGuards(createMemoryRateLimiter()),
      findEmailAccount: async () => null,
    });
    const response = await dispatch(
      new Request(`https://api.example.com/api/auth${path}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: method === 'POST' ? '{}' : undefined,
      })
    );

    expect(response.status).toBe(404);
    expect(await response.text()).toBe('Not Found');
    expect(handler).not.toHaveBeenCalled();
  });
});

describe('error envelope contract', () => {
  it('answers a validation failure and a throttle with bodies the shared auth envelope parses unchanged', async () => {
    const { post } = setup();
    const invalid = await post('/sign-up/email', {
      email: 'asha@example.com',
      password: 'abcdefgh',
    });
    expect(invalid.status).toBe(400);
    const invalidBody = await invalid.json();
    expect(authErrorEnvelopeSchema.parse(invalidBody)).toEqual(invalidBody);
    expect(invalidBody).toMatchObject({ error: { fields: { password: expect.any(String) } } });

    await post('/email-otp/send-verification-otp', { email: 'asha@example.com' });
    const throttled = await post('/email-otp/send-verification-otp', { email: 'asha@example.com' });
    expect(throttled.status).toBe(429);
    const throttledBody = await throttled.json();
    expect(authErrorEnvelopeSchema.parse(throttledBody)).toEqual(throttledBody);
    expect(throttledBody).toMatchObject({ error: { retryAfterSeconds: expect.any(Number) } });
  });

  it('keys a body that is not a JSON object under the body field and never forwards it', async () => {
    const { post, handler } = setup();
    const response = await post('/sign-up/email', []);

    expect(response.status).toBe(400);
    const body = (await response.json()) as {
      error: { code: string; fields: Record<string, string> };
    };
    expect(body.error.code).toBe('validation_failed');
    expect(Object.keys(body.error.fields)).toEqual(['body']);
    expect(handler).not.toHaveBeenCalled();
  });
});

describe('malformed and locked-out code requests', () => {
  it.each([
    ['/email-otp/send-verification-otp', { email: 'not-an-email' }],
    ['/email-otp/verify-email', { email: 'asha@example.com', code: '12' }],
    ['/email-otp/request-password-reset', { email: 'not-an-email' }],
    ['/email-otp/check-verification-otp', { email: 'asha@example.com', code: 'abcdef' }],
    [
      '/email-otp/reset-password',
      { email: 'asha@example.com', code: '123456', newPassword: 'ghijkl34' },
    ],
  ])('rejects a malformed body on %s with a validation error', async (path, body) => {
    const { post, handler } = setup();
    const response = await post(path, body);

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: 'validation_failed' } });
    expect(handler).not.toHaveBeenCalled();
  });

  it('locks recovery code checks after five wrong attempts', async () => {
    const { post, handler } = setup({
      upstream: upstreamError(400, { code: 'INVALID_OTP', message: 'Invalid OTP' }),
    });
    const check = () =>
      post('/email-otp/check-verification-otp', { email: 'asha@example.com', code: '111111' });

    for (let index = 0; index < 5; index += 1) {
      expect((await check()).status).toBe(400);
    }
    expect(await (await check()).json()).toMatchObject({
      error: { code: 'too_many_attempts', retryAfterSeconds: 900 },
    });
    expect(handler).toHaveBeenCalledTimes(5);
  });

  it('still resets after four wrong guesses and one correct check, because the correct check gives its attempt back', async () => {
    const upstream = async (request: Request) => {
      const body = (await request.json()) as { otp: string };
      return body.otp === '123456'
        ? Response.json({ success: true })
        : Response.json({ code: 'INVALID_OTP', message: 'Invalid OTP' }, { status: 400 });
    };
    const { post } = setup({ upstream });
    const check = (code: string) =>
      post('/email-otp/check-verification-otp', { email: 'asha@example.com', code });

    for (let index = 0; index < 4; index += 1) {
      expect((await check('111111')).status).toBe(400);
    }
    expect((await check('123456')).status).toBe(200);

    const reset = await post('/email-otp/reset-password', {
      email: 'asha@example.com',
      code: '123456',
      newPassword: 'ghijkl34',
      confirmPassword: 'ghijkl34',
    });
    expect(reset.status).toBe(200);
  });

  it('locks code-based resets after five wrong attempts', async () => {
    const { post, handler } = setup({
      upstream: upstreamError(400, { code: 'INVALID_OTP', message: 'Invalid OTP' }),
    });
    const reset = () =>
      post('/email-otp/reset-password', {
        email: 'asha@example.com',
        code: '111111',
        newPassword: 'ghijkl34',
        confirmPassword: 'ghijkl34',
      });

    for (let index = 0; index < 5; index += 1) {
      expect((await reset()).status).toBe(400);
    }
    expect(await (await reset()).json()).toMatchObject({
      error: { code: 'too_many_attempts', retryAfterSeconds: 900 },
    });
    expect(handler).toHaveBeenCalledTimes(5);
  });
});
