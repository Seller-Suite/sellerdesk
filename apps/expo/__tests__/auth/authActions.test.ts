import { AUTH_ERROR_CODES, AUTH_ERROR_MESSAGES } from '@repo/contracts';

import { createAuthActions } from '@/auth/authActions';
import { NETWORK_ERROR_MESSAGE } from '@/auth/constants';
import type { AuthActionClient, AuthRequestOutcome, SocialCallbackUrls } from '@/auth/types';

const SUCCESS: AuthRequestOutcome = { error: null };
const CALLBACKS: SocialCallbackUrls = {
  callbackURL: 'https://app.example.test/',
  errorCallbackURL: 'https://app.example.test/sign-in',
};

/** Builds the outcome the Better Auth client resolves with for a failed response: the API envelope beside the HTTP status. */
function failedOutcome(envelope: object, status: number): AuthRequestOutcome {
  return { error: { error: envelope, status, statusText: 'Error' } };
}

// Builds a fake Better Auth client whose calls resolve successfully unless a test overrides them.
function createFakeClient() {
  return {
    signIn: {
      social: jest.fn().mockResolvedValue(SUCCESS),
    },
    emailOtp: {
      sendSignInCode: jest.fn().mockResolvedValue(SUCCESS),
      signIn: jest.fn().mockResolvedValue(SUCCESS),
    },
  };
}

// Creates the actions over a fresh fake client and returns both, so tests can assert on the calls.
function setup() {
  const client = createFakeClient();
  const actions = createAuthActions({
    client: client satisfies AuthActionClient,
    resolveSocialCallbacks: () => CALLBACKS,
  });
  return { client, actions };
}

describe('createAuthActions', () => {
  it('starts social sign-in with the provider and the platform callbacks', async () => {
    const { client, actions } = setup();

    const result = await actions.signInWithSocial('google');

    expect(result).toEqual({ ok: true });
    expect(client.signIn.social).toHaveBeenCalledWith({ provider: 'google', ...CALLBACKS });
  });

  it('reports a failed social sign-in through the error body', async () => {
    const { client, actions } = setup();
    client.signIn.social.mockResolvedValueOnce(
      failedOutcome({ code: 'unknown_provider', message: 'nope' }, 400)
    );

    const result = await actions.signInWithSocial('facebook');

    expect(result).toEqual({
      ok: false,
      error: {
        code: AUTH_ERROR_CODES.UNKNOWN,
        message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.UNKNOWN],
      },
    });
  });

  it('requests a sign-in code for the address', async () => {
    const { client, actions } = setup();

    await actions.sendSignInCode('asha@example.com');

    expect(client.emailOtp.sendSignInCode).toHaveBeenCalledWith({
      email: 'asha@example.com',
    });
  });

  it('verifies the code and returns the server rate-limit delay when throttled', async () => {
    const { client, actions } = setup();
    client.emailOtp.signIn.mockResolvedValueOnce(
      failedOutcome(
        {
          code: AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS,
          message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS],
          retryAfterSeconds: 60,
        },
        429
      )
    );

    const result = await actions.submitSignInCode({
      email: 'asha@example.com',
      code: '012345',
    });

    expect(client.emailOtp.signIn).toHaveBeenCalledWith({
      email: 'asha@example.com',
      code: '012345',
    });
    expect(result).toEqual({
      ok: false,
      error: {
        code: AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS,
        message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS],
        retryAfterSeconds: 60,
      },
    });
  });

  it('maps an expired code to CODE_EXPIRED', async () => {
    const { client, actions } = setup();
    client.emailOtp.signIn.mockResolvedValueOnce(
      failedOutcome(
        {
          code: AUTH_ERROR_CODES.CODE_EXPIRED,
          message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.CODE_EXPIRED],
        },
        400
      )
    );

    const result = await actions.submitSignInCode({
      email: 'asha@example.com',
      code: '012345',
    });

    expect(result).toEqual({
      ok: false,
      error: {
        code: AUTH_ERROR_CODES.CODE_EXPIRED,
        message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.CODE_EXPIRED],
      },
    });
  });

  it('reports a network failure during a code request as NETWORK_ERROR', async () => {
    const { client, actions } = setup();
    client.emailOtp.sendSignInCode.mockRejectedValueOnce(new Error('offline'));

    const result = await actions.sendSignInCode('asha@example.com');

    expect(result).toEqual({
      ok: false,
      error: { code: AUTH_ERROR_CODES.NETWORK_ERROR, message: NETWORK_ERROR_MESSAGE },
    });
  });

  it('treats an error body that is not JSON as an unknown error', async () => {
    const { client, actions } = setup();
    client.emailOtp.sendSignInCode.mockResolvedValueOnce({
      error: { status: 502, statusText: 'Bad Gateway' },
    });

    const result = await actions.sendSignInCode('asha@example.com');

    expect(result).toEqual({
      ok: false,
      error: {
        code: AUTH_ERROR_CODES.UNKNOWN,
        message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.UNKNOWN],
      },
    });
  });
});
