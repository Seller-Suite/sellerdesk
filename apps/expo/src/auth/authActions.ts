import type { AuthActionResult } from '@repo/auth';
import { AUTH_ERROR_CODES, AUTH_ERROR_MESSAGES, signInIdentifierSchema } from '@repo/contracts';

import { toAuthActionError } from './authErrors';
import { NETWORK_FAILURE_ERROR } from './constants';
import type {
  AuthActionClient,
  AuthActions,
  AuthRequestOutcome,
  SocialCallbackUrls,
} from './types';

/** Dependencies of the auth actions: the Better Auth client and the social callbacks for the current platform. */
export type AuthActionDependencies = {
  client: AuthActionClient;
  resolveSocialCallbacks: () => SocialCallbackUrls;
};

/** Runs one Better Auth request and maps its error body or a thrown transport failure to an AuthActionResult. */
export async function runAuthRequest(
  request: () => Promise<AuthRequestOutcome>
): Promise<AuthActionResult> {
  try {
    const outcome = await request();
    if (outcome.error) return { ok: false, error: toAuthActionError(outcome.error) };

    return { ok: true };
  } catch {
    // A thrown error means the request never completed, so the message does not expose the cause.
    return { ok: false, error: { ...NETWORK_FAILURE_ERROR } };
  }
}

/** Builds the auth actions that routes call; every action resolves to an AuthActionResult, reporting transport failures as NETWORK_ERROR. */
export function createAuthActions({
  client,
  resolveSocialCallbacks,
}: AuthActionDependencies): AuthActions {
  return {
    async signInWithIdentifier({ identifier, password }) {
      // An email identifier uses the email method and anything else must be a username.
      const classified = signInIdentifierSchema.safeParse(identifier);
      if (!classified.success) {
        return {
          ok: false,
          error: {
            code: AUTH_ERROR_CODES.INVALID_CREDENTIALS,
            message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.INVALID_CREDENTIALS],
          },
        };
      }

      const credentials = classified.data;
      return runAuthRequest(() =>
        credentials.method === 'email'
          ? client.signIn.email({ email: credentials.email, password })
          : client.signIn.username({ username: credentials.username, password })
      );
    },

    signUpWithEmail: ({ email, password }) =>
      runAuthRequest(() =>
        client.$fetch('/sign-up/email', { method: 'POST', body: { email, password } })
      ),

    async signInWithSocial(provider) {
      // Callbacks are read before the request so a failure to build them is not reported as a network error.
      const callbacks = resolveSocialCallbacks();
      return runAuthRequest(() => client.signIn.social({ provider, ...callbacks }));
    },

    sendVerificationCode: (email) =>
      runAuthRequest(() => client.emailOtp.sendVerificationOtp({ email })),

    verifyEmailCode: ({ email, code }) =>
      runAuthRequest(() => client.emailOtp.verifyEmail({ email, code })),

    requestRecoveryCode: (email) =>
      runAuthRequest(() => client.emailOtp.requestPasswordReset({ email })),

    checkRecoveryCode: ({ email, code }) =>
      runAuthRequest(() => client.emailOtp.checkVerificationOtp({ email, code })),

    resetPassword: (input) => runAuthRequest(() => client.emailOtp.resetPassword(input)),
  };
}
