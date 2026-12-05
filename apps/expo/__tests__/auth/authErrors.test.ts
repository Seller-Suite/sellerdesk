import { AUTH_ERROR_CODES, AUTH_ERROR_MESSAGES } from '@repo/contracts';

import { toAuthActionError } from '@/auth/authErrors';

/** Builds the error object the Better Auth client returns for a failed response: the API envelope beside the HTTP status. */
function clientErrorFor(envelope: unknown, status = 400) {
  return { error: envelope, status, statusText: 'Bad Request' };
}

describe('toAuthActionError', () => {
  it.each(Object.values(AUTH_ERROR_CODES))('keeps the %s code and its message', (code) => {
    expect(toAuthActionError(clientErrorFor({ code, message: AUTH_ERROR_MESSAGES[code] }))).toEqual(
      {
        code,
        message: AUTH_ERROR_MESSAGES[code],
      }
    );
  });

  it('keeps the retry delay from the envelope for throttled responses', () => {
    expect(
      toAuthActionError(
        clientErrorFor(
          {
            code: AUTH_ERROR_CODES.RESEND_TOO_SOON,
            message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.RESEND_TOO_SOON],
            retryAfterSeconds: 42,
          },
          429
        )
      )
    ).toEqual({
      code: AUTH_ERROR_CODES.RESEND_TOO_SOON,
      message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.RESEND_TOO_SOON],
      retryAfterSeconds: 42,
    });
  });

  it('ignores the transport fields the client adds beside the envelope', () => {
    expect(
      toAuthActionError(
        clientErrorFor(
          {
            code: AUTH_ERROR_CODES.INVALID_CREDENTIALS,
            message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.INVALID_CREDENTIALS],
          },
          401
        )
      )
    ).toEqual({
      code: AUTH_ERROR_CODES.INVALID_CREDENTIALS,
      message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.INVALID_CREDENTIALS],
    });
  });

  it('reports request validation as UNKNOWN with the server message', () => {
    expect(
      toAuthActionError(
        clientErrorFor({
          code: 'validation_failed',
          message: 'Enter a valid email address.',
          fields: { email: 'Enter a valid email address.' },
        })
      )
    ).toEqual({ code: AUTH_ERROR_CODES.UNKNOWN, message: 'Enter a valid email address.' });
  });

  it('maps an upstream code the contract does not know to UNKNOWN with the generic message', () => {
    expect(
      toAuthActionError(clientErrorFor({ code: 'INVALID_OTP', message: 'Invalid OTP' }))
    ).toEqual({
      code: AUTH_ERROR_CODES.UNKNOWN,
      message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.UNKNOWN],
    });
  });

  it('does not read a flat body without the envelope as an error', () => {
    expect(
      toAuthActionError({
        code: AUTH_ERROR_CODES.INVALID_CODE,
        message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.INVALID_CODE],
        status: 400,
        statusText: 'Bad Request',
      })
    ).toEqual({
      code: AUTH_ERROR_CODES.UNKNOWN,
      message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.UNKNOWN],
    });
  });

  it('treats a body without a message as malformed', () => {
    expect(toAuthActionError(clientErrorFor({ code: AUTH_ERROR_CODES.INVALID_CODE }))).toEqual({
      code: AUTH_ERROR_CODES.UNKNOWN,
      message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.UNKNOWN],
    });
  });

  it('treats a non-positive retry delay as malformed', () => {
    expect(
      toAuthActionError(
        clientErrorFor({
          code: AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS,
          message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS],
          retryAfterSeconds: 0,
        })
      )
    ).toEqual({
      code: AUTH_ERROR_CODES.UNKNOWN,
      message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.UNKNOWN],
    });
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['a string', 'Bad Request'],
    ['a number', 500],
    ['a transport error with no body', { status: 502, statusText: 'Bad Gateway' }],
  ])('treats %s as an unknown error', (_label, error) => {
    expect(toAuthActionError(error)).toEqual({
      code: AUTH_ERROR_CODES.UNKNOWN,
      message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.UNKNOWN],
    });
  });
});
