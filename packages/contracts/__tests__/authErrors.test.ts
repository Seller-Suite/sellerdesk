import {
  AUTH_ERROR_CODES,
  AUTH_ERROR_MESSAGES,
  AUTH_VALIDATION_ERROR_CODE,
  authErrorEnvelopeSchema,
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

  it('uses lowercase snake_case values that match each constant key', () => {
    for (const [key, value] of Object.entries(AUTH_ERROR_CODES)) {
      expect(value).toBe(key.toLowerCase());
    }
  });

  it('uses the exact duplicate-email message', () => {
    expect(AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.EMAIL_ALREADY_REGISTERED]).toBe(
      'An account with this email already exists. Sign in or reset your password.'
    );
  });

  it('keeps the throttle message free of a fixed duration, since short IP throttles share the code', () => {
    expect(AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS]).toBe(
      'Too many attempts. Please wait and try again.'
    );
    expect(AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS]).not.toMatch(/minute|second/i);
  });

  it('names the unavailable-email code on the wire as its own value', () => {
    expect(AUTH_ERROR_CODES.AUTH_EMAIL_UNAVAILABLE).toBe('auth_email_unavailable');
    expect(AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.AUTH_EMAIL_UNAVAILABLE]).toBe(
      'Account email is unavailable right now.'
    );
  });
});

describe('AUTH_VALIDATION_ERROR_CODE', () => {
  it('is the lowercase validation_failed code from the API error table', () => {
    expect(AUTH_VALIDATION_ERROR_CODE).toBe('validation_failed');
  });
});

describe('timing constants', () => {
  it('match the agreed code lifetime, resend cooldown and lockout', () => {
    expect(OTP_EXPIRY_SECONDS).toBe(600);
    expect(RESEND_COOLDOWN_SECONDS).toBe(30);
    expect(LOCKOUT_SECONDS).toBe(900);
  });
});

describe('authErrorEnvelopeSchema', () => {
  it('accepts a known code with an optional retry delay inside the error', () => {
    expect(
      authErrorEnvelopeSchema.parse({
        error: {
          code: AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS,
          message: 'Too many attempts.',
          retryAfterSeconds: 900,
        },
      })
    ).toEqual({
      error: { code: 'too_many_attempts', message: 'Too many attempts.', retryAfterSeconds: 900 },
    });
  });

  it('accepts the email-unavailable code', () => {
    expect(
      authErrorEnvelopeSchema.safeParse({
        error: {
          code: AUTH_ERROR_CODES.AUTH_EMAIL_UNAVAILABLE,
          message: 'Account email is unavailable right now.',
        },
      }).success
    ).toBe(true);
  });

  it('accepts the request-level validation code with string field errors', () => {
    expect(
      authErrorEnvelopeSchema.parse({
        error: {
          code: AUTH_VALIDATION_ERROR_CODE,
          message: 'Invalid',
          fields: { email: 'Enter a valid email address.' },
        },
      })
    ).toEqual({
      error: {
        code: 'validation_failed',
        message: 'Invalid',
        fields: { email: 'Enter a valid email address.' },
      },
    });
  });

  it('rejects the flat body shape and the old uppercase codes', () => {
    expect(authErrorEnvelopeSchema.safeParse({ code: 'invalid_code', message: 'x' }).success).toBe(
      false
    );
    expect(
      authErrorEnvelopeSchema.safeParse({ error: { code: 'INVALID_CODE', message: 'x' } }).success
    ).toBe(false);
  });

  it('rejects unknown codes, non-positive retry delays and non-string field errors', () => {
    expect(
      authErrorEnvelopeSchema.safeParse({ error: { code: 'something_else', message: 'x' } }).success
    ).toBe(false);
    expect(
      authErrorEnvelopeSchema.safeParse({
        error: { code: AUTH_ERROR_CODES.UNKNOWN, message: 'x', retryAfterSeconds: 0 },
      }).success
    ).toBe(false);
    expect(
      authErrorEnvelopeSchema.safeParse({
        error: { code: AUTH_VALIDATION_ERROR_CODE, message: 'x', fields: { limit: 3 } },
      }).success
    ).toBe(false);
  });
});
