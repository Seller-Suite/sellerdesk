import { AUTH_ERROR_CODES, AUTH_ERROR_MESSAGES, isUndeliverableEmail } from '@repo/contracts';

import { parseEnv } from '../../../src/env';
import { RETRY_AFTER_HEADER } from '../../../src/middleware/constants';
import { AUTH_CLIENT_IP_HEADER, DEFAULT_DISPLAY_NAME } from '../../../src/modules/auth/constants';
import {
  authErrorResponse,
  createEmailAccountLookup,
  createSessionUserReader,
  deriveDisplayName,
  generateUsername,
  isDisabledAuthPath,
  mapFacebookProfileToUser,
  normalizeAuthResponse,
  resolveSocialProviders,
  withAuthClientIp,
} from '../../../src/modules/auth/utils';

// The tests only need the column references, so the database package is replaced rather than loaded.
jest.mock('@repo/database', () => ({
  users: { id: 'users.id', email: 'users.email', emailVerified: 'users.emailVerified' },
}));
jest.mock('drizzle-orm', () => ({
  eq: jest.fn((column: unknown, value: unknown) => ({ column, value })),
}));

const UNKNOWN_MESSAGE = AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.UNKNOWN];

/** Builds a validated environment for the social-provider tests. */
function environmentWith(extra: Record<string, string>) {
  return parseEnv({
    REDIS_URL: 'redis://localhost:6379',
    DATABASE_URL: 'postgres://localhost/example',
    BETTER_AUTH_URL: 'http://localhost:3001',
    BETTER_AUTH_SECRET: 'test-secret-with-at-least-32-characters',
    ...extra,
  });
}

describe('resolveSocialProviders', () => {
  it('derives OAuth options and public names together without exposing credentials in the names', () => {
    const env = environmentWith({
      GOOGLE_CLIENT_ID: 'test-google-id',
      GOOGLE_CLIENT_SECRET: 'test-google-secret',
    });

    expect(resolveSocialProviders(env)).toEqual({
      configuration: {
        google: {
          clientId: 'test-google-id',
          clientSecret: 'test-google-secret',
          requireEmailVerification: true,
        },
      },
      names: ['google'],
    });
  });

  it('advertises Facebook without requiring verified email at sign-in', () => {
    const env = environmentWith({
      FACEBOOK_CLIENT_ID: 'test-facebook-id',
      FACEBOOK_CLIENT_SECRET: 'test-facebook-secret',
    });

    expect(resolveSocialProviders(env)).toEqual({
      configuration: {
        facebook: {
          clientId: 'test-facebook-id',
          clientSecret: 'test-facebook-secret',
          requireEmailVerification: false,
          mapProfileToUser: expect.any(Function),
        },
      },
      names: ['facebook'],
    });
  });

  it('keeps the email Facebook returns and leaves it unverified', () => {
    expect(mapFacebookProfileToUser({ id: '123', email: 'seller@example.com' })).toEqual({
      email: 'seller@example.com',
      emailVerified: false,
    });
  });

  it('uses an undeliverable placeholder email when Facebook returns none', () => {
    const first = mapFacebookProfileToUser({ id: '123' });
    const second = mapFacebookProfileToUser({ id: '123' });

    expect(first.email).toMatch(/^123\+[0-9a-f]{32}@facebook\.invalid$/);
    expect(isUndeliverableEmail(first.email)).toBe(true);
    expect(first.emailVerified).toBe(false);
    expect(second.email).not.toBe(first.email);
  });

  it('needs both the client id and the client secret before a provider is offered', () => {
    // parseEnv rejects a lone client id, so the secret is cleared after parsing to model the half-configured case.
    const env = {
      ...environmentWith({ GOOGLE_CLIENT_ID: 'test-google-id', GOOGLE_CLIENT_SECRET: 'unused' }),
      GOOGLE_CLIENT_SECRET: undefined,
    };

    expect(resolveSocialProviders(env)).toEqual({ configuration: {}, names: [] });
  });

  it('never offers Instagram or LinkedIn, even when every other provider is configured', () => {
    const env = environmentWith({
      GOOGLE_CLIENT_ID: 'test-google-id',
      GOOGLE_CLIENT_SECRET: 'test-google-secret',
      FACEBOOK_CLIENT_ID: 'test-facebook-id',
      FACEBOOK_CLIENT_SECRET: 'test-facebook-secret',
    });

    const { names } = resolveSocialProviders(env);
    expect(names).toEqual(['google', 'facebook']);
    expect(names).not.toContain('instagram');
    expect(names).not.toContain('linkedin');
  });
});

describe('withAuthClientIp', () => {
  it('replaces the client-supplied address and preserves the body', async () => {
    const request = new Request('http://localhost/api/auth/sign-in/email', {
      method: 'POST',
      headers: { [AUTH_CLIENT_IP_HEADER]: '192.0.2.99' },
      body: '{}',
    });

    const requestWithClientIp = withAuthClientIp(request, '192.0.2.10');
    expect(requestWithClientIp.headers.get(AUTH_CLIENT_IP_HEADER)).toBe('192.0.2.10');
    expect(await requestWithClientIp.json()).toEqual({});
  });

  it('removes the client-supplied address when the runtime does not have one', () => {
    const request = new Request('http://localhost/api/auth/get-session', {
      headers: { [AUTH_CLIENT_IP_HEADER]: '192.0.2.99' },
    });

    expect(withAuthClientIp(request, undefined).headers.has(AUTH_CLIENT_IP_HEADER)).toBe(false);
  });
});

describe('generateUsername', () => {
  it('builds a lowercase prefix from the name and a 24-character random suffix', () => {
    expect(generateUsername('Asha Rao')).toMatch(/^asharao_[0-9a-f]{24}$/);
  });

  it('truncates the prefix to ten characters', () => {
    expect(generateUsername('Abcdefghijklmnop')).toMatch(/^abcdefghij_[0-9a-f]{24}$/);
  });

  it('falls back to the default prefix when the name has no letters or digits', () => {
    expect(generateUsername('!!!')).toMatch(/^user_[0-9a-f]{24}$/);
  });

  it('gives each call a different suffix', () => {
    expect(generateUsername('Asha')).not.toBe(generateUsername('Asha'));
  });
});

describe('deriveDisplayName', () => {
  it('title-cases the words before the at sign', () => {
    expect(deriveDisplayName('asha.rao@example.com')).toBe('Asha Rao');
  });

  it('splits the local part on dots, underscores, plus signs and hyphens', () => {
    expect(deriveDisplayName('ravi_kumar+shop-1@example.in')).toBe('Ravi Kumar Shop 1');
  });

  it('collapses repeated separators and surrounding spaces', () => {
    expect(deriveDisplayName('  asha..rao__x@example.com')).toBe('Asha Rao X');
  });

  it('uses the fallback name when nothing usable precedes the at sign', () => {
    expect(deriveDisplayName('@example.com')).toBe(DEFAULT_DISPLAY_NAME);
    expect(deriveDisplayName('...@example.com')).toBe(DEFAULT_DISPLAY_NAME);
  });

  it('caps the name at 100 characters', () => {
    expect(deriveDisplayName(`${'a'.repeat(150)}@example.com`)).toHaveLength(100);
  });
});

describe('createEmailAccountLookup', () => {
  /** Builds a minimal fake of the Drizzle select chain that records each step. */
  function fakeDatabase(rows: { emailVerified: boolean }[]) {
    const limit = jest.fn(async () => rows);
    const where = jest.fn(() => ({ limit }));
    const from = jest.fn(() => ({ where }));
    const select = jest.fn(() => ({ from }));
    return {
      db: { select } as unknown as Parameters<typeof createEmailAccountLookup>[0],
      select,
      from,
      where,
      limit,
    };
  }

  it('returns the verification state of the account that uses the email', async () => {
    const { db, select, from, where, limit } = fakeDatabase([{ emailVerified: true }]);

    await expect(createEmailAccountLookup(db)('asha@example.com')).resolves.toEqual({
      emailVerified: true,
    });
    expect(select).toHaveBeenCalledWith({ emailVerified: 'users.emailVerified' });
    expect(from).toHaveBeenCalledWith({
      id: 'users.id',
      email: 'users.email',
      emailVerified: 'users.emailVerified',
    });
    expect(where).toHaveBeenCalledWith({ column: 'users.email', value: 'asha@example.com' });
    expect(limit).toHaveBeenCalledWith(1);
  });

  it('reports an unverified account as unverified', async () => {
    const { db } = fakeDatabase([{ emailVerified: false }]);

    await expect(createEmailAccountLookup(db)('asha@example.com')).resolves.toEqual({
      emailVerified: false,
    });
  });

  it('returns null when no account uses the email', async () => {
    const { db } = fakeDatabase([]);

    await expect(createEmailAccountLookup(db)('new@example.com')).resolves.toBeNull();
  });
});

describe('isDisabledAuthPath', () => {
  it.each([
    '/send-verification-email',
    '/verify-email',
    '/reset-password',
    '/reset-password/',
    '//reset-password',
    '/%72eset-password',
    '/sign-in/email',
    '/change-email',
    '/delete-user/callback',
  ])('refuses %s', (endpointPath) => {
    expect(isDisabledAuthPath(endpointPath)).toBe(true);
  });

  it('refuses a malformed escape rather than letting it reach Better Auth', () => {
    expect(isDisabledAuthPath('/%E0%A4%A')).toBe(true);
  });

  it.each(['/sign-in/email-otp', '/email-otp/verify-email', '/get-session', '/reset-passwords'])(
    'allows %s',
    (endpointPath) => {
      expect(isDisabledAuthPath(endpointPath)).toBe(false);
    }
  );
});

describe('authErrorResponse', () => {
  it('returns the shared message and status for a code inside the error envelope', async () => {
    const response = authErrorResponse(AUTH_ERROR_CODES.INVALID_CODE);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: {
        code: 'invalid_code',
        message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.INVALID_CODE],
      },
    });
  });

  it('includes the retry delay inside the error only when one is given', async () => {
    const throttled = await authErrorResponse(AUTH_ERROR_CODES.RESEND_TOO_SOON, {
      retryAfterSeconds: 30,
    }).json();
    const plain = await authErrorResponse(AUTH_ERROR_CODES.RESEND_TOO_SOON).json();

    expect(throttled).toEqual({
      error: {
        code: 'resend_too_soon',
        message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.RESEND_TOO_SOON],
        retryAfterSeconds: 30,
      },
    });
    expect(plain).toEqual({
      error: {
        code: 'resend_too_soon',
        message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.RESEND_TOO_SOON],
      },
    });
    expect(plain).not.toHaveProperty('error.retryAfterSeconds');
  });

  it('lets the caller override the status', () => {
    expect(authErrorResponse(AUTH_ERROR_CODES.UNKNOWN, { status: 502 }).status).toBe(502);
  });
});

describe('normalizeAuthResponse', () => {
  it('passes successful responses through unchanged', async () => {
    const success = Response.json({ token: 'session-token' });

    expect(await normalizeAuthResponse(success, 'verify-code')).toBe(success);
  });

  it('turns a throttled send into a cooldown and a throttled check into an attempt lockout', async () => {
    const throttle = (seconds: string) => new Headers({ [RETRY_AFTER_HEADER]: seconds });
    const send = await normalizeAuthResponse(
      new Response(null, { status: 429, headers: throttle('30') }),
      'send-code'
    );
    const check = await normalizeAuthResponse(
      new Response(null, { status: 429, headers: throttle('42') }),
      'verify-code'
    );

    expect(send.status).toBe(429);
    expect(await send.json()).toEqual({
      error: {
        code: 'resend_too_soon',
        message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.RESEND_TOO_SOON],
        retryAfterSeconds: 30,
      },
    });
    expect(check.status).toBe(429);
    expect(await check.json()).toEqual({
      error: {
        code: 'too_many_attempts',
        message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS],
        retryAfterSeconds: 42,
      },
    });
  });

  it.each([undefined, '0', '1.5', 'soon', '-3'])(
    'omits the retry delay when the Retry-After value is %s',
    async (value) => {
      const headers =
        value === undefined ? undefined : new Headers({ [RETRY_AFTER_HEADER]: value });
      const response = await normalizeAuthResponse(
        new Response(null, { status: 429, headers }),
        'verify-code'
      );

      expect(await response.json()).toEqual({
        error: {
          code: 'too_many_attempts',
          message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS],
        },
      });
    }
  );

  it('leaves a 429 on a flow-less request as unknown, without a throttle code', async () => {
    const response = await normalizeAuthResponse(
      new Response(null, { status: 429, headers: new Headers({ [RETRY_AFTER_HEADER]: '30' }) })
    );

    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({
      error: { code: 'unknown', message: UNKNOWN_MESSAGE },
    });
  });

  it.each<[upstreamCode: string, status: number, code: string]>([
    ['INVALID_OTP', 400, 'invalid_code'],
    ['OTP_EXPIRED', 400, 'code_expired'],
    ['EMAIL_NOT_VERIFIED', 403, 'email_not_verified'],
    ['USER_ALREADY_EXISTS', 409, 'email_already_registered'],
  ])('maps Better Auth %s (status %i) to %s', async (upstreamCode, status, code) => {
    const response = await normalizeAuthResponse(
      Response.json({ code: upstreamCode, message: 'internal detail' }, { status }),
      'verify-code'
    );
    const body = (await response.json()) as { error: { code: string; message: string } };

    expect(response.status).toBe(status);
    expect(body.error.code).toBe(code);
    expect(body.error.message).not.toBe('internal detail');
  });

  it('keeps unrecognised upstream failures generic and keeps their HTTP status', async () => {
    const response = await normalizeAuthResponse(
      Response.json({ code: 'SOMETHING_NEW', message: 'secret detail' }, { status: 422 }),
      'verify-code'
    );

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      error: { code: 'unknown', message: UNKNOWN_MESSAGE },
    });
  });

  it('answers 500 when an unrecognised reply carries no error status', async () => {
    const response = await normalizeAuthResponse(
      new Response(null, { status: 302 }),
      'verify-code'
    );

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: { code: 'unknown', message: UNKNOWN_MESSAGE },
    });
  });

  it('treats a non-JSON failure body as unknown and keeps a client-error status', async () => {
    const response = await normalizeAuthResponse(
      new Response('<html>gateway</html>', { status: 502 }),
      'verify-code'
    );

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      error: { code: 'unknown', message: UNKNOWN_MESSAGE },
    });
  });

  it.each([
    ['a JSON null body', () => Response.json(null, { status: 400 })],
    ['a non-string code', () => Response.json({ code: 7 }, { status: 400 })],
    ['an inherited object key', () => Response.json({ code: 'toString' }, { status: 400 })],
    ['another inherited object key', () => Response.json({ code: 'constructor' }, { status: 400 })],
  ])('treats %s as an unknown error', async (_label, build) => {
    const response = await normalizeAuthResponse(build(), 'verify-code');

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: { code: 'unknown', message: UNKNOWN_MESSAGE },
    });
  });
});

describe('createSessionUserReader', () => {
  const sessionUser = { id: 'user-1', name: 'Asha Rao', role: 'user', emailVerified: true };
  const unverifiedUser = { ...sessionUser, emailVerified: false };
  const expectedUser = { id: 'user-1', name: 'Asha Rao', role: 'user' };

  it('reads a fresh session without the cookie cache or a refresh', async () => {
    const getSession = jest.fn(async () => ({ user: sessionUser }));
    const headers = new Headers({ cookie: 'session=abc' });

    expect(
      await createSessionUserReader(getSession, { requireVerifiedEmail: false })(headers)
    ).toEqual(expectedUser);
    expect(getSession).toHaveBeenCalledWith({
      headers,
      query: { disableCookieCache: true, disableRefresh: true },
    });
  });

  it('accepts an unverified email when verification is not required, as for a social sign-in', async () => {
    const getSession = jest.fn(async () => ({ user: unverifiedUser }));
    expect(
      await createSessionUserReader(getSession, { requireVerifiedEmail: false })(new Headers())
    ).toEqual(expectedUser);
  });

  it('refuses an unverified email when verification is required, as for the admin routes', async () => {
    const getSession = jest.fn(async () => ({ user: unverifiedUser }));
    expect(
      await createSessionUserReader(getSession, { requireVerifiedEmail: true })(new Headers())
    ).toBeNull();
  });

  it('accepts a verified email when verification is required', async () => {
    const getSession = jest.fn(async () => ({ user: sessionUser }));
    expect(
      await createSessionUserReader(getSession, { requireVerifiedEmail: true })(new Headers())
    ).toEqual(expectedUser);
  });

  it.each([true, false])(
    'returns null when there is no session (verification required: %s)',
    async (requireVerifiedEmail) => {
      expect(
        await createSessionUserReader(async () => null, { requireVerifiedEmail })(new Headers())
      ).toBeNull();
    }
  );
});
