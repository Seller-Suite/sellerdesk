import type { AuthActionResult } from '@repo/auth';
import { AUTH_ERROR_CODES } from '@repo/contracts';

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
  /** The route that owns these actions is still mounted. */
  isCurrent?: () => boolean;
};

/** Runs one Better Auth request and maps its error body or a thrown transport failure to an AuthActionResult. */
export async function runAuthRequest(
  request: () => Promise<AuthRequestOutcome>
): Promise<AuthActionResult> {
  try {
    const outcome = await request();
    // The client outcome must explicitly report its error slot; an absent/malformed answer is not acceptance.
    if (!outcome || typeof outcome !== 'object' || !('error' in outcome)) {
      return { ok: false, error: { code: AUTH_ERROR_CODES.UNKNOWN, message: '' } };
    }
    if (outcome.error !== null) {
      return { ok: false, error: toAuthActionError(outcome.error) };
    }

    return { ok: true };
  } catch {
    // A thrown transport error leaves delivery/authentication uncertain; never retry automatically.
    return { ok: false, error: { ...NETWORK_FAILURE_ERROR } };
  }
}

/** Builds a single-flight action set; an unmounted route cannot send a retained request or accept its result. */
export function createAuthActions({
  client,
  resolveSocialCallbacks,
  isCurrent = () => true,
}: AuthActionDependencies): AuthActions {
  let inFlight = false;
  const refused: AuthActionResult = {
    ok: false,
    error: { code: AUTH_ERROR_CODES.UNKNOWN, message: '' },
  };
  /** No automatic replay; only a new explicit action may start after the current request has settled. */
  async function run(request: () => Promise<AuthRequestOutcome>): Promise<AuthActionResult> {
    if (inFlight || !isCurrent()) return refused;
    inFlight = true;
    try {
      const outcome = await runAuthRequest(request);
      return isCurrent() ? outcome : refused;
    } finally {
      inFlight = false;
    }
  }
  return {
    signInWithSocial: (provider) =>
      run(() => {
        const callbacks = resolveSocialCallbacks();
        return isCurrent()
          ? client.signIn.social({ provider, ...callbacks })
          : Promise.resolve({ error: undefined });
      }),
    sendSignInCode: (email) => run(() => client.emailOtp.sendSignInCode({ email })),
    submitSignInCode: (body) => run(() => client.emailOtp.signIn(body)),
  };
}
