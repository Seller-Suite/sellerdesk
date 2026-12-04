import { AUTH_ERROR_CODES, AUTH_ERROR_MESSAGES } from '@repo/contracts';

import { toAuthActionError } from '@/auth/authErrors';

describe('toAuthActionError', () => {
  it.each(Object.values(AUTH_ERROR_CODES))('keeps the %s code and its message', (code) => {
    expect(toAuthActionError({ code, message: AUTH_ERROR_MESSAGES[code] })).toEqual({
      code,
      message: AUTH_ERROR_MESSAGES[code],
    });
  });

  it('keeps the retry delay for throttled responses', () => {
    expect(
      toAuthActionError({
        code: AUTH_ERROR_CODES.RESEND_TOO_SOON,
        message: AUTH_ERROR_MESSAGES.RESEND_TOO_SOON,
        retryAfterSeconds: 42,
      })
    ).toEqual({
      code: AUTH_ERROR_CODES.RESEND_TOO_SOON,
      message: AUTH_ERROR_MESSAGES.RESEND_TOO_SOON,
      retryAfterSeconds: 42,
    });
  });

  it('ignores the transport fields Better Auth adds to an error body', () => {
    expect(
      toAuthActionError({
        code: AUTH_ERROR_CODES.INVALID_CREDENTIALS,
        message: AUTH_ERROR_MESSAGES.INVALID_CREDENTIALS,
        status: 401,
        statusText: 'Unauthorized',
      })
    ).toEqual({
      code: AUTH_ERROR_CODES.INVALID_CREDENTIALS,
      message: AUTH_ERROR_MESSAGES.INVALID_CREDENTIALS,
    });
  });

  it('reports request validation as UNKNOWN with the server message', () => {
    expect(
      toAuthActionError({ code: 'VALIDATION_ERROR', message: 'Enter a valid email address.' })
    ).toEqual({ code: AUTH_ERROR_CODES.UNKNOWN, message: 'Enter a valid email address.' });
  });

  it('maps an upstream code the contract does not know to UNKNOWN with the generic message', () => {
    expect(toAuthActionError({ code: 'INVALID_OTP', message: 'Invalid OTP' })).toEqual({
      code: AUTH_ERROR_CODES.UNKNOWN,
      message: AUTH_ERROR_MESSAGES.UNKNOWN,
    });
  });

  it('treats a body without a message as malformed', () => {
    expect(toAuthActionError({ code: AUTH_ERROR_CODES.INVALID_CODE })).toEqual({
      code: AUTH_ERROR_CODES.UNKNOWN,
      message: AUTH_ERROR_MESSAGES.UNKNOWN,
    });
  });

  it('treats a non-positive retry delay as malformed', () => {
    expect(
      toAuthActionError({
        code: AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS,
        message: AUTH_ERROR_MESSAGES.TOO_MANY_ATTEMPTS,
        retryAfterSeconds: 0,
      })
    ).toEqual({ code: AUTH_ERROR_CODES.UNKNOWN, message: AUTH_ERROR_MESSAGES.UNKNOWN });
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['a string', 'Bad Request'],
    ['a number', 500],
  ])('treats %s as an unknown error', (_label, error) => {
    expect(toAuthActionError(error)).toEqual({
      code: AUTH_ERROR_CODES.UNKNOWN,
      message: AUTH_ERROR_MESSAGES.UNKNOWN,
    });
  });
});
