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
      email: jest.fn().mockResolvedValue(SUCCESS),
      username: jest.fn().mockResolvedValue(SUCCESS),
      social: jest.fn().mockResolvedValue(SUCCESS),
    },
    emailOtp: {
      sendVerificationOtp: jest.fn().mockResolvedValue(SUCCESS),
      verifyEmail: jest.fn().mockResolvedValue(SUCCESS),
      requestPasswordReset: jest.fn().mockResolvedValue(SUCCESS),
      checkVerificationOtp: jest.fn().mockResolvedValue(SUCCESS),
      resetPassword: jest.fn().mockResolvedValue(SUCCESS),
    },
    $fetch: jest.fn().mockResolvedValue(SUCCESS),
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
  describe('sign-in', () => {
    it('signs in with an email identifier through the email method', async () => {
      const { client, actions } = setup();

      const result = await actions.signInWithIdentifier({
        identifier: '  Asha@Example.com ',
        password: 'example1',
      });

      expect(result).toEqual({ ok: true });
      expect(client.signIn.email).toHaveBeenCalledWith({
        email: 'asha@example.com',
        password: 'example1',
      });
      expect(client.signIn.username).not.toHaveBeenCalled();
    });

    it('signs in with a username identifier through the username method', async () => {
      const { client, actions } = setup();

      await actions.signInWithIdentifier({ identifier: 'asha_seller', password: 'example1' });

      expect(client.signIn.username).toHaveBeenCalledWith({
        username: 'asha_seller',
        password: 'example1',
      });
      expect(client.signIn.email).not.toHaveBeenCalled();
    });

    it('answers an identifier that is neither an email nor a username without calling the API', async () => {
      const { client, actions } = setup();

      const result = await actions.signInWithIdentifier({ identifier: 'a@', password: 'x' });

      expect(result).toEqual({
        ok: false,
        error: {
          code: AUTH_ERROR_CODES.INVALID_CREDENTIALS,
          message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.INVALID_CREDENTIALS],
        },
      });
      expect(client.signIn.email).not.toHaveBeenCalled();
      expect(client.signIn.username).not.toHaveBeenCalled();
    });

    it('maps a rejected password to the invalid credentials error', async () => {
      const { client, actions } = setup();
      client.signIn.email.mockResolvedValueOnce(
        failedOutcome(
          {
            code: AUTH_ERROR_CODES.INVALID_CREDENTIALS,
            message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.INVALID_CREDENTIALS],
          },
          401
        )
      );

      const result = await actions.signInWithIdentifier({
        identifier: 'asha@example.com',
        password: 'wrong',
      });

      expect(result).toEqual({
        ok: false,
        error: {
          code: AUTH_ERROR_CODES.INVALID_CREDENTIALS,
          message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.INVALID_CREDENTIALS],
        },
      });
    });

    it('passes EMAIL_NOT_VERIFIED through so the screen can route to verification', async () => {
      const { client, actions } = setup();
      client.signIn.email.mockResolvedValueOnce(
        failedOutcome(
          {
            code: AUTH_ERROR_CODES.EMAIL_NOT_VERIFIED,
            message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.EMAIL_NOT_VERIFIED],
          },
          403
        )
      );

      const result = await actions.signInWithIdentifier({
        identifier: 'asha@example.com',
        password: 'example1',
      });

      expect(result).toEqual({
        ok: false,
        error: {
          code: AUTH_ERROR_CODES.EMAIL_NOT_VERIFIED,
          message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.EMAIL_NOT_VERIFIED],
        },
      });
    });

    it('reports a thrown transport failure as a network error', async () => {
      const { client, actions } = setup();
      client.signIn.email.mockRejectedValueOnce(new TypeError('Network request failed'));

      const result = await actions.signInWithIdentifier({
        identifier: 'asha@example.com',
        password: 'example1',
      });

      expect(result).toEqual({
        ok: false,
        error: { code: AUTH_ERROR_CODES.NETWORK_ERROR, message: NETWORK_ERROR_MESSAGE },
      });
    });
  });

  describe('sign-up and social sign-in', () => {
    it('posts only the email and password to the sign-up endpoint', async () => {
      const { client, actions } = setup();

      const result = await actions.signUpWithEmail({
        email: 'asha@example.com',
        password: 'example1',
      });

      expect(result).toEqual({ ok: true });
      expect(client.$fetch).toHaveBeenCalledWith('/sign-up/email', {
        method: 'POST',
        body: { email: 'asha@example.com', password: 'example1' },
      });
    });

    it('maps an already registered address to EMAIL_ALREADY_REGISTERED', async () => {
      const { client, actions } = setup();
      client.$fetch.mockResolvedValueOnce(
        failedOutcome(
          {
            code: AUTH_ERROR_CODES.EMAIL_ALREADY_REGISTERED,
            message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.EMAIL_ALREADY_REGISTERED],
          },
          409
        )
      );

      const result = await actions.signUpWithEmail({
        email: 'asha@example.com',
        password: 'example1',
      });

      expect(result).toEqual({
        ok: false,
        error: {
          code: AUTH_ERROR_CODES.EMAIL_ALREADY_REGISTERED,
          message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.EMAIL_ALREADY_REGISTERED],
        },
      });
    });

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
  });

  describe('email codes and password recovery', () => {
    it('requests a verification code for the address', async () => {
      const { client, actions } = setup();

      await actions.sendVerificationCode('asha@example.com');

      expect(client.emailOtp.sendVerificationOtp).toHaveBeenCalledWith({
        email: 'asha@example.com',
      });
    });

    it('verifies the code and returns the server rate-limit delay when throttled', async () => {
      const { client, actions } = setup();
      client.emailOtp.verifyEmail.mockResolvedValueOnce(
        failedOutcome(
          {
            code: AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS,
            message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS],
            retryAfterSeconds: 60,
          },
          429
        )
      );

      const result = await actions.verifyEmailCode({
        email: 'asha@example.com',
        code: '012345',
      });

      expect(client.emailOtp.verifyEmail).toHaveBeenCalledWith({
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
      client.emailOtp.checkVerificationOtp.mockResolvedValueOnce(
        failedOutcome(
          {
            code: AUTH_ERROR_CODES.CODE_EXPIRED,
            message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.CODE_EXPIRED],
          },
          400
        )
      );

      const result = await actions.checkRecoveryCode({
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

    it('requests a recovery code through the password reset endpoint', async () => {
      const { client, actions } = setup();

      const result = await actions.requestRecoveryCode('asha@example.com');

      expect(result).toEqual({ ok: true });
      expect(client.emailOtp.requestPasswordReset).toHaveBeenCalledWith({
        email: 'asha@example.com',
      });
    });

    it('checks a recovery code without resetting the password', async () => {
      const { client, actions } = setup();

      await actions.checkRecoveryCode({ email: 'asha@example.com', code: '012345' });

      expect(client.emailOtp.checkVerificationOtp).toHaveBeenCalledWith({
        email: 'asha@example.com',
        code: '012345',
      });
      expect(client.emailOtp.resetPassword).not.toHaveBeenCalled();
    });

    it('sends the code and both password fields to the reset endpoint', async () => {
      const { client, actions } = setup();
      const input = {
        email: 'asha@example.com',
        code: '012345',
        newPassword: 'example1',
        confirmPassword: 'example1',
      };

      const result = await actions.resetPassword(input);

      expect(result).toEqual({ ok: true });
      expect(client.emailOtp.resetPassword).toHaveBeenCalledWith(input);
    });

    it('reports a network failure during a code request as NETWORK_ERROR', async () => {
      const { client, actions } = setup();
      client.emailOtp.sendVerificationOtp.mockRejectedValueOnce(new Error('offline'));

      const result = await actions.sendVerificationCode('asha@example.com');

      expect(result).toEqual({
        ok: false,
        error: { code: AUTH_ERROR_CODES.NETWORK_ERROR, message: NETWORK_ERROR_MESSAGE },
      });
    });

    it('treats an error body that is not JSON as an unknown error', async () => {
      const { client, actions } = setup();
      client.emailOtp.requestPasswordReset.mockResolvedValueOnce({
        error: { status: 502, statusText: 'Bad Gateway' },
      });

      const result = await actions.requestRecoveryCode('asha@example.com');

      expect(result).toEqual({
        ok: false,
        error: {
          code: AUTH_ERROR_CODES.UNKNOWN,
          message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.UNKNOWN],
        },
      });
    });
  });
});
