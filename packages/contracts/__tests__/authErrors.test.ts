import {
  AUTH_ERROR_CODES,
  AUTH_ERROR_MESSAGES,
  AUTH_VALIDATION_ERROR_CODE,
  authErrorBodySchema,
  LOCKOUT_SECONDS,
  RESEND_COOLDOWN_SECONDS,
  OTP_EXPIRY_SECONDS,
} from '../src';

describe('AUTH_ERROR_CODES and AUTH_ERROR_MESSAGES', () => {
  it('has a visible message for every code', () => {
    for (const code of Object.values(AUTH_ERROR_CODES)) {
      expect(AUTH_ERROR_MESSAGES[code].length).toBeGreaterThan(0);
    }
  });

  it('uses the exact duplicate-email message', () => {
    expect(AUTH_ERROR_MESSAGES.EMAIL_ALREADY_REGISTERED).toBe(
      'An account with this email already exists. Sign in or reset your password.'
    );
  });

  it('keeps the throttle message free of a fixed duration, since short IP throttles share the code', () => {
    expect(AUTH_ERROR_MESSAGES.TOO_MANY_ATTEMPTS).toBe(
      'Too many attempts. Please wait and try again.'
    );
    expect(AUTH_ERROR_MESSAGES.TOO_MANY_ATTEMPTS).not.toMatch(/minute|second/i);
  });

  it('names the unavailable-email code on the wire as its own value', () => {
    expect(AUTH_ERROR_CODES.AUTH_EMAIL_UNAVAILABLE).toBe('AUTH_EMAIL_UNAVAILABLE');
    expect(AUTH_ERROR_MESSAGES.AUTH_EMAIL_UNAVAILABLE).toBe(
      'Account email is unavailable right now.'
    );
  });
});

describe('timing constants', () => {
  it('match the agreed code lifetime, resend cooldown and lockout', () => {
    expect(OTP_EXPIRY_SECONDS).toBe(600);
    expect(RESEND_COOLDOWN_SECONDS).toBe(30);
    expect(LOCKOUT_SECONDS).toBe(900);
  });
});

describe('authErrorBodySchema', () => {
  it('accepts a known code with an optional retry delay', () => {
    expect(
      authErrorBodySchema.parse({
        code: AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS,
        message: 'Too many attempts.',
        retryAfterSeconds: 900,
      })
    ).toEqual({ code: 'TOO_MANY_ATTEMPTS', message: 'Too many attempts.', retryAfterSeconds: 900 });
  });

  it('accepts the email-unavailable code', () => {
    expect(
      authErrorBodySchema.safeParse({
        code: AUTH_ERROR_CODES.AUTH_EMAIL_UNAVAILABLE,
        message: 'Account email is unavailable right now.',
      }).success
    ).toBe(true);
  });

  it('accepts the request-level validation code', () => {
    expect(
      authErrorBodySchema.safeParse({ code: AUTH_VALIDATION_ERROR_CODE, message: 'Invalid' })
        .success
    ).toBe(true);
  });

  it('rejects unknown codes and non-positive retry delays', () => {
    expect(authErrorBodySchema.safeParse({ code: 'SOMETHING_ELSE', message: 'x' }).success).toBe(
      false
    );
    expect(
      authErrorBodySchema.safeParse({ code: 'UNKNOWN', message: 'x', retryAfterSeconds: 0 }).success
    ).toBe(false);
  });
});
